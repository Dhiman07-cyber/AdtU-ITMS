"use client";

import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle
} from '@/components/ui/dialog';
import { APP_NAME } from '@/config/runtime'; // Import APP_NAME
import { useAuth } from '@/contexts/auth-context';
import { getUserProfile } from '@/lib/profile-service';
import { safeImageSrc } from '@/lib/security/url-sanitizer';
import { BusPassVerificationResult } from '@/lib/types';
import { motion } from "motion/react";
import jsQR from 'jsqr';
import {
	AlertCircle,
	Bus,
	Camera,
	Loader2,
	Scan,
	ShieldCheck,
	X,
	XCircle
} from 'lucide-react';
import Image from 'next/image';
import { useEffect,useRef,useState } from 'react';

interface BusPassScannerModalProps {
    isOpen: boolean;
    onClose: () => void;
    onScanSuccess?: (result: BusPassVerificationResult) => void;
    theme?: 'light' | 'dark';
}

function checkOfflineRoster(scannedData: string, busId?: string): BusPassVerificationResult | null {
    if (typeof window === 'undefined' || !busId || busId === 'driver_bus') return null;
    try {
        const trimmedScan = String(scannedData || '').trim();
        if (!trimmedScan) return null;

        // H-7 FIX: Strictly scope offline roster lookup to the active operating bus only (never cross-bus merge)
        let roster: any[] = [];
        const raw =
            localStorage.getItem(`itms_offline_roster_${busId}`) ||
            localStorage.getItem(`itms_offline_roster_${busId.replace('bus_', '')}`);
        if (raw) {
            try {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) roster = parsed;
            } catch {
                // ignore malformed storage entry
            }
        }
        if (roster.length === 0) return null;

        // Exact UID or enrollmentId match only (never substring .includes())
        const student = roster.find(
            (s) => s && (s.uid === trimmedScan || s.enrollmentId === trimmedScan)
        );
        if (!student) return null;

        const nowMs = Date.now();
        const isStatusActive = student.status === 'active';
        const isPastSoftBlock = Boolean(student.softBlock && new Date(student.softBlock).getTime() <= nowMs);
        const isNotExpired = !student.validUntil || new Date(student.validUntil).getTime() > nowMs;

        if (isStatusActive && !isPastSoftBlock && isNotExpired) {
            return {
                status: 'success',
                canBoard: true,
                offlineVerified: true,
                message: 'Offline Roster Verified',
                studentData: {
                    fullName: student.fullName || 'Student',
                    enrollmentId: student.enrollmentId || 'N/A',
                    profilePhotoUrl: student.profilePhotoUrl || null,
                    assignedBus: student.busId || busId,
                    assignedRoute: student.routeId || '',
                    routeId: student.routeId || '',
                    assignedShift: student.shift || 'Morning',
                    shift: student.shift || 'Morning',
                    validUntil: student.validUntil || null,
                    status: 'active',
                    gender: student.gender || 'N/A',
                } as any
            } as any;
        }

        return {
            status: isPastSoftBlock ? 'soft_blocked' : !isNotExpired ? 'expired' : 'invalid',
            canBoard: false,
            rejectionCode: isPastSoftBlock ? 'SOFT_BLOCKED' : 'EXPIRED_PASS',
            offlineVerified: true,
            message: isPastSoftBlock
                ? 'Pass Soft-Blocked (Offline Check)'
                : !isNotExpired
                ? 'Bus Pass Expired (Offline Check)'
                : 'Student Status Inactive (Offline Check)',
        } as any;
    } catch (e) {
        console.warn('[OfflineRoster] Error checking roster:', e);
        return null;
    }
}

export default function BusPassScannerModal({ isOpen, onClose, onScanSuccess, theme = 'dark' }: BusPassScannerModalProps) {
    const isDark = theme === 'dark';
    const { currentUser, userData } = useAuth();
    const appName = APP_NAME;
    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const animationRef = useRef<number | null>(null);
    const isScanningRef = useRef<boolean>(false);
    const cameraStreamRef = useRef<MediaStream | null>(null);

    const [isScanning, setIsScanning] = useState(false);
    const [cameraError, setCameraError] = useState<string | null>(null);
    const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
    const [scanResult, setScanResult] = useState<BusPassVerificationResult | null>(null);
    const [isVerifying, setIsVerifying] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Auto-start logic moved to bottom

    const stopScanning = () => {
        isScanningRef.current = false;

        if (cameraStreamRef.current) {
            cameraStreamRef.current.getTracks().forEach(track => track.stop());
            cameraStreamRef.current = null;
        }

        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            setCameraStream(null);
        }

        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }

        if (animationRef.current) {
            cancelAnimationFrame(animationRef.current);
            animationRef.current = null;
        }

        setIsScanning(false);
    };

    const startScanning = async () => {
        setError(null);
        setCameraError(null);
        setScanResult(null);
        setIsScanning(true);
        isScanningRef.current = true;

        try {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                throw new Error('Camera not supported.');
            }

            // Request camera (prefer environment/back camera)
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: { ideal: 'environment' },
                    width: { ideal: 1280, min: 640 },
                    height: { ideal: 720, min: 480 }
                },
                audio: false
            }).catch(async (err) => {
                console.log('Environment camera failed, trying user camera...', err);
                return navigator.mediaDevices.getUserMedia({
                    video: {
                        width: { ideal: 1280, min: 640 },
                        height: { ideal: 720, min: 480 },
                    },
                    audio: false
                });
            });

            if (!stream) throw new Error('Unable to access camera.');

            setCameraStream(stream);
            cameraStreamRef.current = stream;

            if (videoRef.current) {
                videoRef.current.srcObject = stream;
                videoRef.current.setAttribute('playsinline', 'true');
                videoRef.current.setAttribute('autoplay', 'true');
                videoRef.current.setAttribute('muted', 'true');

                // Detect actual facing mode to fix mirroring
                const videoTrack = stream.getVideoTracks()[0];
                const settings = videoTrack.getSettings();
                const facingMode = settings.facingMode;

                // Mirror ONLY if using front/user camera
                if (facingMode === 'user') {
                    videoRef.current.style.transform = 'scaleX(-1)';
                } else {
                    videoRef.current.style.transform = 'scaleX(1)';
                }

                await new Promise<void>((resolve) => {
                    if (videoRef.current) {
                        videoRef.current.oncanplay = () => resolve();
                    } else {
                        resolve();
                    }
                });

                if (videoRef.current) await videoRef.current.play();
                requestAnimationFrame(scanQRCode);
            }
        } catch (err: any) {
            console.error('Camera error:', err);
            setCameraError(err.message || 'Failed to access camera');
            setIsScanning(false);
        }
    };

    useEffect(() => {
        const handleVisibilityChange = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible' && isScanningRef.current) {
                if (animationRef.current) cancelAnimationFrame(animationRef.current);
                animationRef.current = requestAnimationFrame(scanQRCode);
            }
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', handleVisibilityChange);
        }
        return () => {
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', handleVisibilityChange);
            }
        };
    }, []);

    const scanQRCode = async () => {
        if (!isScanningRef.current) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
            return;
        }

        if (!videoRef.current || !canvasRef.current) {
            animationRef.current = requestAnimationFrame(scanQRCode);
            return;
        }

        const video = videoRef.current;
        const canvas = canvasRef.current;
        const context = canvas.getContext('2d', { willReadFrequently: true });

        if (!context || video.readyState !== video.HAVE_ENOUGH_DATA) {
            animationRef.current = requestAnimationFrame(scanQRCode);
            return;
        }

        // 1. Try Native BarcodeDetector (Fastest)
        if ('BarcodeDetector' in window) {
            try {
                // @ts-ignore
                const barcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
                const barcodes = await barcodeDetector.detect(video);

                if (barcodes.length > 0) {
                    handleScanSuccess(barcodes[0].rawValue);
                    return;
                }
            } catch (e) {
                // Native failed, continue to fallback
            }
        }

        // 2. Fallback: Optimized jsQR
        // Downscale for performance (Scan at 480px width max)
        const scanWidth = 480;
        const scale = scanWidth / video.videoWidth;
        const scanHeight = video.videoHeight * scale;

        if (canvas.width !== scanWidth || canvas.height !== scanHeight) {
            canvas.width = scanWidth;
            canvas.height = scanHeight;
        }

        context.drawImage(video, 0, 0, scanWidth, scanHeight);

        const imageData = context.getImageData(0, 0, scanWidth, scanHeight);
        // Robust scanning including inversion attempts (white on black QR)
        const code = jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'attemptBoth'
        });

        if (code && code.data) {
            handleScanSuccess(code.data);
            return;
        }

        // Continue scanning
        animationRef.current = requestAnimationFrame(scanQRCode);
    };

    const handleScanSuccess = (data: string) => {
        stopScanning();
        verifyStudent(data);
    };

    const verifyStudent = async (scannedData: string) => {
        setIsVerifying(true);
        // H-7 FIX: For drivers, let the server resolve the authoritative active_trips.bus_id
        // instead of sending a hardcoded 'driver_bus' or static primary busId (which breaks relief drivers).
        const offlineBusId = (userData as any)?.busIds?.[0] || (userData as any)?.busId || undefined;
        const scannerBusIdPayload = (userData as any)?.role === 'driver' ? undefined : offlineBusId;

        // Dead-zone boarding: If navigator is offline, verify immediately against offline roster
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            console.log('📶 Device offline, checking local offline roster fallback...');
            const offlineResult = checkOfflineRoster(scannedData, offlineBusId);
            if (offlineResult) {
                setScanResult(offlineResult);
                if (onScanSuccess) onScanSuccess(offlineResult);
                setIsVerifying(false);
                return;
            }
            setError('Device is offline and student is not in the offline bus roster.');
            setIsVerifying(false);
            return;
        }

        try {
            if (!currentUser?.uid) throw new Error('Not authenticated');

            // Get auth token for secure API call
            const { auth } = await import('@/lib/firebase');
            const token = await auth.currentUser?.getIdToken();
            if (!token) throw new Error('Unable to get authentication token');

            const isEncryptedToken = scannedData.length > 60 && /^[A-Za-z0-9_-]+$/.test(scannedData);

            let response;

            if (isEncryptedToken) {
                response = await fetch('/api/bus-pass/verify-secure-qr', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({
                        secureToken: scannedData,
                        ...(scannerBusIdPayload ? { scannerBusId: scannerBusIdPayload } : {}),
                    }),
                });
            } else {
                response = await fetch('/api/bus-pass/verify-student', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`
                    },
                    body: JSON.stringify({
                        studentUid: scannedData,
                        ...(scannerBusIdPayload ? { scannerBusId: scannerBusIdPayload } : {}),
                    }),
                });
            }

            const result = await response.json();
            setScanResult(result);
            if (onScanSuccess) onScanSuccess(result);

        } catch (err: any) {
            // Dead-zone fallback: if network request timed out or failed, check local roster
            console.warn('Network verification failed, checking offline bus roster...', err);
            const offlineResult = checkOfflineRoster(scannedData, offlineBusId);
            if (offlineResult) {
                setScanResult(offlineResult);
                if (onScanSuccess) onScanSuccess(offlineResult);
            } else {
                setError(err.message || 'Verification failed');
            }
        } finally {
            setIsVerifying(false);
        }
    };

    const getStudentStatus = () => {
        const resAny = scanResult as any;
        if (resAny && (resAny.canBoard === false || resAny.status !== 'success')) {
            return {
                status: resAny.rejectionCode || 'DENIED',
                label: resAny.rejectionCode ? String(resAny.rejectionCode).replace(/_/g, ' ') : 'Denied',
                color: 'text-red-400',
                bgColor: 'bg-red-500/20',
            };
        }
        const rawStatus = String((scanResult?.studentData as any)?.status || '').toLowerCase();
        if (rawStatus && rawStatus !== 'active') {
            return {
                status: rawStatus.toUpperCase(),
                label: rawStatus.replace(/_/g, ' '),
                color: 'text-red-400',
                bgColor: 'bg-red-500/20',
            };
        }
        if (!scanResult?.studentData?.validUntil) {
            return { status: 'ACTIVE', label: 'Active', color: 'text-green-400', bgColor: 'bg-green-500/20' };
        }
        const validUntilDate = new Date(scanResult.studentData.validUntil);
        if (validUntilDate >= new Date()) {
            return { status: 'ACTIVE', label: 'Active', color: 'text-green-400', bgColor: 'bg-green-500/20' };
        }
        return { status: 'EXPIRED', label: 'Expired', color: 'text-red-400', bgColor: 'bg-red-500/20' };
    };

    const getValidUntilDisplay = () => {
        if (!scanResult?.studentData?.validUntil) return 'N/A';
        return new Date(scanResult.studentData.validUntil).toLocaleDateString('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric'
        });
    };

    const resetScan = () => {
        setScanResult(null);
        setError(null);
        startScanning();
    };

    // Auto-start scanning when opened
    useEffect(() => {
        if (isOpen) {
            startScanning();
        } else {
            stopScanning();
        }
        return () => {
            stopScanning();
        };
    }, [isOpen]);

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
            <DialogContent showCloseButton={false} className="sm:max-w-[380px] p-0 overflow-visible bg-transparent border-none shadow-none z-[10005]">
                {/* Scanner View - Follows map theme directly */}
                {!scanResult && (
                    <div className={`rounded-3xl overflow-hidden shadow-2xl border relative ${
                        isDark
                            ? 'bg-[#0e111d] border-white/10 text-white'
                            : 'bg-white border-slate-200 text-slate-900'
                    }`}>
                        {/* Compact Header */}
                        <div className={`flex items-center justify-between gap-3 px-4 py-3 border-b ${
                            isDark ? 'bg-[#141828] border-white/10' : 'bg-slate-50 border-slate-200/80'
                        }`}>
                            <DialogHeader className="space-y-0 gap-0.5 text-left p-0">
                                <DialogTitle className={`flex items-center gap-2.5 text-sm font-semibold leading-tight ${
                                    isDark ? 'text-white' : 'text-slate-900'
                                }`}>
                                    <div className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                                        isDark ? 'bg-blue-500/15 text-blue-400' : 'bg-blue-100 text-blue-600'
                                    }`}>
                                        <Scan className="w-4 h-4" />
                                    </div>
                                    <div className="min-w-0">
                                        <span className="block leading-tight">Bus Pass Scanner</span>
                                        <DialogDescription className={`text-[11px] font-normal leading-tight mt-0.5 ${
                                            isDark ? 'text-slate-400' : 'text-slate-500'
                                        }`}>
                                            Scan student QR to verify
                                        </DialogDescription>
                                    </div>
                                </DialogTitle>
                            </DialogHeader>
                            <button
                                type="button"
                                onClick={onClose}
                                aria-label="Close scanner"
                                className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
                                    isDark
                                        ? 'bg-white/10 hover:bg-white/20 text-slate-300'
                                        : 'bg-slate-200/80 hover:bg-slate-300/80 text-slate-600'
                                }`}
                            >
                                <X className="w-4 h-4" />
                            </button>
                        </div>

                        {/* Viewfinder Area */}
                        <div className="p-3.5 space-y-3">
                            <div className="relative aspect-square max-h-[300px] w-full mx-auto bg-black rounded-2xl overflow-hidden flex items-center justify-center">
                                {!isScanning && !isVerifying && !error && (
                                    <div className="text-center space-y-3 p-4">
                                        <div className="w-12 h-12 rounded-2xl bg-blue-500/15 border border-blue-500/25 flex items-center justify-center mx-auto">
                                            <Camera className="w-6 h-6 text-blue-400" />
                                        </div>
                                        <p className="text-xs text-slate-400">Camera paused</p>
                                    </div>
                                )}

                                {isScanning && (
                                    <>
                                        <video
                                            ref={videoRef}
                                            autoPlay
                                            playsInline
                                            muted
                                            poster="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1' height='1'%3E%3Crect width='1' height='1' fill='%23000000'/%3E%3C/svg%3E"
                                            className="w-full h-full object-cover bg-black"
                                        />
                                        <canvas ref={canvasRef} className="hidden" />

                                        {/* Lightweight GPU-composited scanning overlay */}
                                        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                                            <div className="relative w-[72%] h-[72%] rounded-2xl border border-white/25 overflow-hidden">
                                                {/* Corner brackets */}
                                                <div className="absolute top-0 left-0 w-7 h-7 border-t-[3px] border-l-[3px] border-blue-400 rounded-tl-xl" />
                                                <div className="absolute top-0 right-0 w-7 h-7 border-t-[3px] border-r-[3px] border-blue-400 rounded-tr-xl" />
                                                <div className="absolute bottom-0 left-0 w-7 h-7 border-b-[3px] border-l-[3px] border-blue-400 rounded-bl-xl" />
                                                <div className="absolute bottom-0 right-0 w-7 h-7 border-b-[3px] border-r-[3px] border-blue-400 rounded-br-xl" />

                                                {/* Smooth 60fps transform-only scan line */}
                                                <motion.div
                                                    className="w-full h-0.5 bg-gradient-to-r from-transparent via-blue-400 to-transparent will-change-transform"
                                                    initial={{ y: 8 }}
                                                    animate={{ y: [8, 196, 8] }}
                                                    transition={{ duration: 2.2, repeat: Infinity, ease: "easeInOut" }}
                                                />
                                            </div>
                                        </div>
                                    </>
                                )}

                                {isVerifying && (
                                    <div className="flex flex-col items-center gap-2.5 p-4">
                                        <Loader2 className="w-8 h-8 text-blue-500 animate-spin" />
                                        <p className="text-xs font-medium text-slate-300">Verifying pass...</p>
                                    </div>
                                )}

                                {error && (
                                    <div className="absolute inset-0 z-40 bg-black/85 flex items-center justify-center p-4">
                                        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 text-center max-w-[260px] shadow-2xl space-y-2.5">
                                            <AlertCircle className="w-9 h-9 text-red-500 mx-auto" />
                                            <h3 className="text-sm font-semibold text-white">Scanner error</h3>
                                            <p className="text-red-400 text-xs">{error}</p>
                                            <Button size="sm" onClick={resetScan} variant="outline" className="border-red-500/40 text-red-400 hover:bg-red-500/10 w-full rounded-xl cursor-pointer">
                                                Try again
                                            </Button>
                                        </div>
                                    </div>
                                )}

                                {cameraError && !isScanning && (
                                    <div className="absolute inset-0 z-40 bg-black/85 flex items-center justify-center p-4">
                                        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 text-center max-w-[260px] shadow-2xl space-y-2.5">
                                            <Camera className="w-8 h-8 text-amber-400 mx-auto" />
                                            <p className="text-xs text-slate-300">{cameraError}</p>
                                            <Button size="sm" onClick={startScanning} className="bg-blue-600 hover:bg-blue-700 text-white w-full rounded-xl cursor-pointer">
                                                Retry camera
                                            </Button>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Subtle caption outside the viewfinder */}
                            <p className={`text-center text-xs font-medium ${
                                isDark ? 'text-slate-400' : 'text-slate-500'
                            }`}>
                                {isScanning ? 'Align QR code within frame' : 'Ready to scan student bus pass'}
                            </p>

                            {/* External camera control button (outside viewfinder) */}
                            {isScanning ? (
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={stopScanning}
                                    className={`w-full h-10 rounded-xl text-xs font-semibold cursor-pointer ${
                                        isDark
                                            ? 'bg-red-500/15 hover:bg-red-500/25 border-red-500/30 text-red-300'
                                            : 'bg-red-50 hover:bg-red-100 border-red-200 text-red-600'
                                    }`}
                                >
                                    Stop scanning
                                </Button>
                            ) : (
                                <Button
                                    type="button"
                                    onClick={startScanning}
                                    className="w-full h-10 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
                                >
                                    Start camera
                                </Button>
                            )}
                        </div>
                    </div>
                )}

                {/* Result Card - Follows map theme directly */}
                {scanResult && (
                    <div className={`w-full max-w-[380px] mx-auto rounded-[28px] overflow-hidden shadow-2xl border animate-in fade-in zoom-in-95 duration-200 ${
                        isDark
                            ? 'bg-[#0f1019] border-white/10 text-white'
                            : 'bg-white border-slate-200 text-slate-900'
                    }`}>
                        {/* Header with Logo - centered */}
                        <div className={`w-full px-4 py-3 flex items-center justify-center border-b relative ${
                            isDark
                                ? 'border-white/5 bg-gradient-to-r from-[#1a1b2e] to-[#0f1019]'
                                : 'border-slate-200/80 bg-slate-50'
                        }`}>
                            <div className="flex items-center gap-2">
                                <Image src="/adtu-new-logo.svg" alt="AdtU" width={72} height={20} priority loading="eager" className="h-5 w-auto object-contain flex-shrink-0" />
                                <span className={`text-[11px] font-semibold tracking-normal ${isDark ? 'text-white/80' : 'text-slate-700'}`}>Assam down town University</span>
                            </div>
                        </div>

                        {/* Result Content */}
                        <div className="p-4">
                            {(() => {
                                const resAny = scanResult as any;
                                const canBoard = resAny?.canBoard === true && resAny?.status === 'success';
                                const rejectionCode = resAny?.rejectionCode as string | undefined;
                                const assignedBusDisplay = (scanResult.studentData?.assignedBus || 'N/A').replace(/^bus_/, '');
                                const assignedRouteDisplay = ((scanResult.studentData as any)?.routeId || (scanResult.studentData as any)?.assignedRoute || 'N/A').replace(/^route_/, '');
                                const statusDisplay = getStudentStatus();

                                if (!scanResult.studentData) {
                                    return (
                                        /* ACCESS DENIED STATE (no student record) */
                                        <div className="flex flex-col items-center justify-center text-center py-10">
                                            <div className={`w-20 h-20 rounded-2xl flex items-center justify-center border mb-6 ${
                                                isDark ? 'bg-red-500/10 border-red-500/20' : 'bg-red-50 border-red-200'
                                            }`}>
                                                <XCircle className="h-10 w-10 text-red-500" />
                                            </div>
                                            <h3 className={`text-xl font-black mb-2 uppercase tracking-tight ${isDark ? 'text-white' : 'text-slate-900'}`}>Access Denied</h3>
                                            <p className={`text-sm font-medium leading-relaxed px-6 ${isDark ? 'text-white/60' : 'text-slate-600'}`}>
                                                {scanResult.message || 'Unable to verify this passenger ID.'}
                                            </p>
                                        </div>
                                    );
                                }

                                return (
                                    <div className="flex flex-col items-center">
                                        {/* C-2 FIX: Explicit Boarding Approved / Denied Banner */}
                                        <div className={`w-full rounded-xl px-3.5 py-2.5 border mb-3.5 flex items-center gap-2.5 ${
                                            canBoard
                                                ? (isDark ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300' : 'bg-emerald-50 border-emerald-200 text-emerald-700')
                                                : (isDark ? 'bg-red-500/15 border-red-500/40 text-red-300' : 'bg-red-50 border-red-200 text-red-700')
                                        }`}>
                                            {canBoard ? (
                                                <ShieldCheck className="w-5 h-5 shrink-0" />
                                            ) : (
                                                <XCircle className="w-5 h-5 shrink-0" />
                                            )}
                                            <div className="min-w-0 text-left">
                                                <div className="text-xs font-black uppercase tracking-wider">
                                                    {canBoard ? 'Boarding Approved' : `Boarding Denied${rejectionCode ? ` • ${rejectionCode.replace(/_/g, ' ')}` : ''}`}
                                                </div>
                                                {!canBoard && scanResult.message && (
                                                    <p className="text-[11px] font-medium opacity-90 leading-snug mt-0.5">
                                                        {scanResult.message}
                                                    </p>
                                                )}
                                            </div>
                                        </div>

                                        {/* Bus & Route Info Bar */}
                                        <div className={`w-full flex items-center justify-between rounded-xl px-4 py-2 border mb-4 ${
                                            isDark
                                                ? 'bg-[#1a1b2e] border-white/5'
                                                : 'bg-slate-50 border-slate-200/80'
                                        }`}>
                                            <div className="flex items-center gap-2">
                                                <Bus className={`w-4 h-4 ${isDark ? 'text-blue-400' : 'text-blue-600'}`} />
                                                <span className={`text-sm font-black ${isDark ? 'text-white' : 'text-slate-900'}`}>Bus-{assignedBusDisplay}</span>
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                                <span className={`text-[10px] font-medium ${isDark ? 'text-white/50' : 'text-slate-500'}`}>Route</span>
                                                <span className={`text-sm font-bold ${isDark ? 'text-blue-400' : 'text-blue-600'}`}>{assignedRouteDisplay}</span>
                                            </div>
                                        </div>

                                        {/* Profile Photo */}
                                        <div className={`w-28 h-28 rounded-full border-4 overflow-hidden shadow-2xl mb-4 ${
                                            canBoard
                                                ? (isDark ? 'bg-gradient-to-br from-emerald-500/20 to-blue-500/20 border-emerald-500/40' : 'bg-emerald-50 border-emerald-300')
                                                : (isDark ? 'bg-red-500/20 border-red-500/40' : 'bg-red-50 border-red-300')
                                        }`}>
                                            {scanResult.studentData.profilePhotoUrl ? (
                                                <Image src={safeImageSrc(scanResult.studentData.profilePhotoUrl)} width={112} height={112} className="w-full h-full object-cover" alt="Profile" />
                                            ) : (
                                                <div className="w-full h-full flex items-center justify-center">
                                                    {canBoard ? (
                                                        <ShieldCheck className={`h-12 w-12 ${isDark ? 'text-emerald-400' : 'text-emerald-600'}`} />
                                                    ) : (
                                                        <XCircle className="h-12 w-12 text-red-500" />
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {/* Name */}
                                        <h3 className={`text-xl font-black tracking-tight text-center mb-1 max-w-[280px] truncate ${isDark ? 'text-white' : 'text-slate-900'}`}>{scanResult.studentData.fullName}</h3>

                                        {/* Offline Roster Verified Badge (Dead-Zone Boarding) */}
                                        {canBoard && Boolean(resAny?.offlineVerified) && (
                                            <div className={`flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-bold tracking-wide mb-2 animate-pulse ${
                                                isDark
                                                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-400'
                                                    : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                            }`}>
                                                <ShieldCheck className={`w-3.5 h-3.5 ${isDark ? 'text-emerald-400' : 'text-emerald-600'}`} />
                                                <span>Offline Roster Verified</span>
                                            </div>
                                        )}

                                        {/* Enrollment ID */}
                                        <div className={`px-4 py-1.5 rounded-xl border text-xs font-bold tracking-widest font-mono mb-5 flex items-center gap-1.5 ${
                                            isDark
                                                ? 'bg-[#1a1b2e] border-white/5 text-white/60'
                                                : 'bg-slate-100 border-slate-200 text-slate-700'
                                        }`}>
                                            {scanResult.studentData.enrollmentId || 'N/A'}
                                        </div>

                                        {/* Info Grid */}
                                        <div className="w-full grid grid-cols-2 gap-2.5">
                                            <div className={`rounded-xl p-3 border text-center ${
                                                isDark ? 'bg-[#1a1b2e] border-white/5' : 'bg-slate-50 border-slate-200/80'
                                            }`}>
                                                <span className={`text-[10px] font-medium block mb-1 ${isDark ? 'text-white/45' : 'text-slate-500'}`}>Shift</span>
                                                <span className={`text-sm font-semibold capitalize ${isDark ? 'text-white' : 'text-slate-900'}`}>{(scanResult.studentData.shift || 'Morning').toLowerCase()}</span>
                                            </div>
                                            <div className={`rounded-xl p-3 border text-center ${
                                                isDark ? 'bg-[#1a1b2e] border-white/5' : 'bg-slate-50 border-slate-200/80'
                                            }`}>
                                                <span className={`text-[10px] font-medium block mb-1 ${isDark ? 'text-white/45' : 'text-slate-500'}`}>Valid until</span>
                                                <span className={`text-sm font-semibold ${isDark ? 'text-white' : 'text-slate-900'}`}>{getValidUntilDisplay()}</span>
                                            </div>
                                            <div className={`col-span-2 rounded-xl p-3 border text-center ${
                                                isDark ? 'bg-[#1a1b2e] border-white/5' : 'bg-slate-50 border-slate-200/80'
                                            }`}>
                                                <span className={`text-[10px] font-medium block mb-1 ${isDark ? 'text-white/45' : 'text-slate-500'}`}>Status</span>
                                                <span className={`text-sm font-semibold capitalize ${
                                                    canBoard && statusDisplay.status === 'ACTIVE'
                                                        ? (isDark ? 'text-green-400' : 'text-emerald-600')
                                                        : (isDark ? 'text-red-400' : 'text-red-600')
                                                }`}>
                                                    {statusDisplay.label}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })()}

                            {/* Footer Actions */}
                            <div className="flex gap-2 mt-5">
                                <Button onClick={resetScan} className="flex-1 bg-blue-600 hover:bg-blue-700 text-white border-0 shadow-lg h-11 text-sm font-bold rounded-xl cursor-pointer">
                                    Scan Next
                                </Button>
                                <Button
                                    onClick={onClose}
                                    variant="ghost"
                                    className={`flex-1 h-11 text-sm font-medium rounded-xl border cursor-pointer ${
                                        isDark
                                            ? 'bg-white/5 hover:bg-white/10 text-white border-white/10'
                                            : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-200'
                                    }`}
                                >
                                    Done
                                </Button>
                            </div>
                        </div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
