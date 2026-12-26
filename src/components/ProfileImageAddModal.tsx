"use client";

import { Button } from "@/components/ui/button";
import { Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle } from "@/components/ui/dialog";
import { Slider } from "@/components/ui/slider";
import { uploadImage } from "@/lib/upload";
import { AlertCircle,Camera,Check,Loader2,Plus,RotateCcw,X,ZoomIn,ZoomOut } from "lucide-react";
import { useEffect,useRef,useState } from "react";

interface ProfileImageAddModalProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: (newImageUrl: string, file?: File) => void | Promise<void>;
    maxSizeMB?: number;
    immediateUpload?: boolean;
    initialImageUrl?: string | null;
}

const revokeObjectUrl = (url?: string | null) => {
    if (url?.startsWith('blob:')) {
        URL.revokeObjectURL(url);
    }
};

export default function ProfileImageAddModal({
    isOpen,
    onClose,
    onConfirm,
    maxSizeMB = 2,
    immediateUpload = true,
    initialImageUrl = null,
}: ProfileImageAddModalProps) {
    const [step, setStep] = useState<'select' | 'crop' | 'uploading' | 'success' | 'error'>(
        initialImageUrl ? 'crop' : 'select'
    );
    const [selectedFile, setSelectedFile] = useState<File | null>(null);
    const [previewUrl, setPreviewUrl] = useState<string | null>(initialImageUrl || null);
    const [zoom, setZoom] = useState(1);
    const [position, setPosition] = useState({ x: 0, y: 0 });
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const [error, setError] = useState<string | null>(null);
    const [imgAspect, setImgAspect] = useState(1);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const imageRef = useRef<HTMLImageElement | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const pinchStartDistRef = useRef<number | null>(null);
    const pinchStartZoomRef = useRef<number>(1);
    const positionRef = useRef(position);
    const dragStartRef = useRef(dragStart);
    const zoomRef = useRef(zoom);
    positionRef.current = position;
    dragStartRef.current = dragStart;
    zoomRef.current = zoom;

    useEffect(() => {
        if (isOpen) {
            if (initialImageUrl) {
                setPreviewUrl(initialImageUrl);
                setStep('crop');
            } else {
                setPreviewUrl(null);
                setStep('select');
            }
            setSelectedFile(null);
            setZoom(1);
            setPosition({ x: 0, y: 0 });
            setError(null);
            setImgAspect(1);
            pinchStartDistRef.current = null;
        } else {
            revokeObjectUrl(previewUrl);
            setStep('select');
            setSelectedFile(null);
            setPreviewUrl(null);
            setZoom(1);
            setPosition({ x: 0, y: 0 });
            setError(null);
            setImgAspect(1);
            pinchStartDistRef.current = null;
            if (fileInputRef.current) {
                fileInputRef.current.value = '';
            }
        }
    }, [isOpen, initialImageUrl]);

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        // Validate file type
        if (!file.type.startsWith('image/')) {
            setError('Please select an image file');
            return;
        }

        // Validate file size
        if (file.size > maxSizeMB * 1024 * 1024) {
            setError(`Image must be less than ${maxSizeMB}MB`);
            return;
        }

        setError(null);
        setSelectedFile(file);

        revokeObjectUrl(previewUrl);

        const reader = new FileReader();
        reader.onload = () => {
            const dataUrl = typeof reader.result === 'string' ? reader.result : '';
            if (!dataUrl) {
                setError('Unable to read the selected image. Please try again.');
                return;
            }
            setPreviewUrl(dataUrl);
            setZoom(1);
            setPosition({ x: 0, y: 0 });
            setImgAspect(1);
            setStep('crop');
        };
        reader.onerror = () => {
            setError('Unable to read the selected image. Please try again.');
        };
        reader.readAsDataURL(file);
    };

    const getTouchDistance = (touches: TouchList | React.TouchList) => {
        const dx = touches[0].clientX - touches[1].clientX;
        const dy = touches[0].clientY - touches[1].clientY;
        return Math.hypot(dx, dy);
    };

    const handleDragStart = (e: React.MouseEvent | React.TouchEvent) => {
        if (e.cancelable) {
            e.preventDefault();
        }
        if ('touches' in e && e.touches.length === 2) {
            setIsDragging(false);
            pinchStartDistRef.current = getTouchDistance(e.touches);
            pinchStartZoomRef.current = zoomRef.current;
            return;
        }
        pinchStartDistRef.current = null;
        setIsDragging(true);
        const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
        const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
        const start = { x: clientX - positionRef.current.x, y: clientY - positionRef.current.y };
        dragStartRef.current = start;
        setDragStart(start);
    };

    const handleDragMove = (e: MouseEvent | TouchEvent) => {
        if ('touches' in e && e.touches.length === 2) {
            if (e.cancelable) e.preventDefault();
            if (pinchStartDistRef.current === null) {
                pinchStartDistRef.current = getTouchDistance(e.touches);
                pinchStartZoomRef.current = zoomRef.current;
                return;
            }
            const currentDist = getTouchDistance(e.touches);
            const scaleFactor = currentDist / pinchStartDistRef.current;
            const nextZoom = Math.min(3, Math.max(0.5, Number((pinchStartZoomRef.current * scaleFactor).toFixed(2))));
            setZoom(nextZoom);
            return;
        }
        if (!isDragging) return;
        if ('touches' in e && e.cancelable) {
            e.preventDefault();
        }
        const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
        const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
        setPosition({
            x: clientX - dragStartRef.current.x,
            y: clientY - dragStartRef.current.y,
        });
    };

    const handleDragEnd = (e?: TouchEvent | MouseEvent) => {
        if (e && 'touches' in e && e.touches.length === 1) {
            pinchStartDistRef.current = null;
            const start = {
                x: e.touches[0].clientX - positionRef.current.x,
                y: e.touches[0].clientY - positionRef.current.y,
            };
            dragStartRef.current = start;
            setDragStart(start);
            setIsDragging(true);
            return;
        }
        pinchStartDistRef.current = null;
        setIsDragging(false);
    };

    useEffect(() => {
        const el = containerRef.current;
        if (!el && !isDragging) return;
        const onWindowMove = (ev: MouseEvent | TouchEvent) => handleDragMove(ev);
        const onWindowEnd = (ev: MouseEvent | TouchEvent) => handleDragEnd(ev);
        if (isDragging || step === 'crop') {
            window.addEventListener('mousemove', onWindowMove);
            window.addEventListener('mouseup', onWindowEnd);
            el?.addEventListener('touchmove', onWindowMove, { passive: false });
            el?.addEventListener('touchend', onWindowEnd);
            el?.addEventListener('touchcancel', onWindowEnd);
        }
        return () => {
            window.removeEventListener('mousemove', onWindowMove);
            window.removeEventListener('mouseup', onWindowEnd);
            el?.removeEventListener('touchmove', onWindowMove);
            el?.removeEventListener('touchend', onWindowEnd);
            el?.removeEventListener('touchcancel', onWindowEnd);
        };
    }, [isDragging, step]);

    const cropImage = async (): Promise<Blob | null> => {
        if (!canvasRef.current || !imageRef.current || !previewUrl) return null;

        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        const outputSize = 400; // Output size for profile photo
        const containerSize = 256; // Match the CSS container size (w-64 h-64 = 256px)
        const outputScale = outputSize / containerSize; // Scale up to output resolution

        canvas.width = outputSize;
        canvas.height = outputSize;

        const img = imageRef.current;
        const natWidth = img.naturalWidth;
        const natHeight = img.naturalHeight;

        // Calculate how object-fit: cover displays the image
        const containerAspect = 1; // Square container
        const imgAspect = natWidth / natHeight;

        let drawWidth: number, drawHeight: number;

        if (imgAspect > containerAspect) {
            drawHeight = containerSize;
            drawWidth = containerSize * imgAspect;
        } else {
            drawWidth = containerSize;
            drawHeight = containerSize / imgAspect;
        }

        const baseX = (containerSize - drawWidth) / 2;
        const baseY = (containerSize - drawHeight) / 2;

        ctx.clearRect(0, 0, outputSize, outputSize);
        ctx.save();

        ctx.beginPath();
        ctx.arc(outputSize / 2, outputSize / 2, outputSize / 2, 0, Math.PI * 2);
        ctx.clip();

        ctx.fillStyle = '#1f2937';
        ctx.fillRect(0, 0, outputSize, outputSize);

        ctx.translate(outputSize / 2, outputSize / 2);
        ctx.scale(outputScale, outputScale);
        ctx.translate(-containerSize / 2, -containerSize / 2);

        const originX = containerSize / 2;
        const originY = containerSize / 2;

        ctx.translate(originX, originY);

        ctx.translate(position.x, position.y);
        ctx.scale(zoom, zoom);

        ctx.translate(-originX, -originY);

        ctx.drawImage(
            img,
            baseX,
            baseY,
            drawWidth,
            drawHeight
        );

        ctx.restore();
        return new Promise((resolve) => {
            canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.9);
        });
    };

    const handleCropConfirm = async () => {
        if (!previewUrl) return;

        setStep('uploading');
        setError(null);

        try {
            const croppedBlob = await cropImage();
            if (!croppedBlob) {
                throw new Error('Failed to crop image');
            }

            const baseName = selectedFile ? selectedFile.name.replace(/\.[^/.]+$/, '.jpg') : 'profile-photo.jpg';
            const croppedFile = new File([croppedBlob], baseName, { type: 'image/jpeg' });

            if (immediateUpload) {
                // Upload to Cloudinary
                const uploadedUrl = await uploadImage(croppedFile);

                if (!uploadedUrl) {
                    throw new Error('Failed to upload image');
                }

                // Call the confirm callback with the new URL
                await onConfirm(uploadedUrl);
            } else {
                // Local handling - Convert cropped 400x400 JPEG to a persistent data URL
                // so it survives page refresh/re-login in localStorage without uploading to Cloudinary yet.
                const dataUrl = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onloadend = () => resolve(String(reader.result || ''));
                    reader.onerror = () => reject(new Error('Failed to read cropped image'));
                    reader.readAsDataURL(croppedBlob);
                });

                await onConfirm(dataUrl, croppedFile);
            }

            setStep('success');
            setTimeout(() => {
                onClose();
            }, 1000);
        } catch (err: any) {
            console.error('Error processing image:', err);
            setError(err.message || 'Failed to process image');
            setStep('error');
        }
    };

    const resetCrop = () => {
        setZoom(1);
        setPosition({ x: 0, y: 0 });
    };

    return (
        <Dialog open={isOpen} onOpenChange={onClose}>
            <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto bg-white dark:bg-[#0c0e1a] border border-rose-200/70 dark:border-gray-800 text-slate-900 dark:text-white">
                <DialogHeader className="text-left space-y-1">
                    <DialogTitle className="text-slate-900 dark:text-white flex items-center gap-2">
                        <Camera className="h-5 w-5 text-rose-600 dark:text-blue-400 shrink-0" />
                        <span>
                            {step === 'select' && 'Add Profile Photo'}
                            {step === 'crop' && (initialImageUrl && !selectedFile ? 'Edit Profile Photo' : 'Adjust Photo')}
                            {step === 'uploading' && 'Uploading...'}
                            {step === 'success' && 'Success!'}
                            {step === 'error' && 'Upload Failed'}
                        </span>
                    </DialogTitle>
                    <DialogDescription className="text-slate-600 dark:text-gray-400 text-left">
                        {step === 'select' && `Select a profile photo (max ${maxSizeMB}MB)`}
                        {step === 'crop' && 'Drag to position and pinch or slide to zoom'}
                        {step === 'uploading' && (immediateUpload ? 'Please wait while we upload the photo...' : 'Processing image...')}
                        {step === 'success' && 'Profile photo ready!'}
                        {step === 'error' && 'Something went wrong. Please try again.'}
                    </DialogDescription>
                </DialogHeader>

                <div className="py-4">
                    {/* Step: Select Image */}
                    {step === 'select' && (
                        <div className="space-y-4">
                            <div
                                onClick={() => fileInputRef.current?.click()}
                                className="border-2 border-dashed border-rose-200 dark:border-gray-600 rounded-xl p-8 text-center cursor-pointer hover:border-rose-400 dark:hover:border-blue-500 hover:bg-rose-50/60 dark:hover:bg-blue-500/5 transition-colors"
                            >
                                <Plus className="h-12 w-12 text-rose-500 dark:text-gray-400 mx-auto mb-3" />
                                <p className="text-slate-800 dark:text-gray-300 font-medium">Click to select image</p>
                                <p className="text-slate-500 dark:text-gray-500 text-sm mt-1">PNG, JPG, WEBP up to {maxSizeMB}MB</p>
                            </div>

                            <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/*"
                                onChange={handleFileSelect}
                                className="hidden"
                            />

                            {error && (
                                <div className="flex items-center gap-2 text-red-400 text-sm bg-red-400/10 p-3 rounded-lg">
                                    <AlertCircle className="h-4 w-4 flex-shrink-0" />
                                    <span>{error}</span>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Step: Crop Image */}
                    {step === 'crop' && previewUrl && (
                        <div className="space-y-4">
                            <div
                                ref={containerRef}
                                className="relative w-64 h-64 mx-auto rounded-full overflow-hidden bg-rose-50 dark:bg-gray-800 border-4 border-rose-200 dark:border-gray-700 cursor-move flex items-center justify-center touch-none select-none"
                                onMouseDown={handleDragStart}
                                onTouchStart={handleDragStart}
                            >
                                <img
                                    key={previewUrl}
                                    ref={imageRef}
                                    src={previewUrl}
                                    alt="Preview"
                                    crossOrigin={previewUrl.startsWith('blob:') || previewUrl.startsWith('data:') ? undefined : 'anonymous'}
                                    onLoad={(e) => {
                                        const { naturalWidth, naturalHeight } = e.currentTarget;
                                        if (naturalWidth > 0 && naturalHeight > 0) {
                                            setImgAspect(naturalWidth / naturalHeight);
                                        }
                                    }}
                                    style={{
                                        transform: `translate(${position.x}px, ${position.y}px) scale(${zoom})`,
                                        transformOrigin: 'center',
                                        maxWidth: 'none',
                                        width: imgAspect >= 1 ? 'auto' : '100%',
                                        height: imgAspect >= 1 ? '100%' : 'auto',
                                        pointerEvents: 'none',
                                    }}
                                    draggable={false}
                                />
                                {/* Circular overlay guide */}
                                <div className="absolute inset-0 pointer-events-none">
                                    <div className="w-full h-full rounded-full border-4 border-white/20" />
                                </div>
                            </div>

                            {/* Zoom Controls */}
                            <div className="flex items-center gap-3 px-4">
                                <ZoomOut className="h-4 w-4 text-slate-600 dark:text-gray-400" />
                                <Slider
                                    value={[zoom]}
                                    min={0.5}
                                    max={3}
                                    step={0.1}
                                    onValueChange={(value) => setZoom(value[0])}
                                    className="flex-1"
                                />
                                <ZoomIn className="h-4 w-4 text-slate-600 dark:text-gray-400" />
                            </div>

                            <div className="flex justify-center gap-2">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={resetCrop}
                                    className="border-rose-200 dark:border-gray-600 text-slate-700 dark:text-gray-300 hover:bg-rose-50 dark:hover:bg-gray-800"
                                >
                                    <RotateCcw className="h-4 w-4 mr-1" />
                                    Reset
                                </Button>
                            </div>

                            <div className="flex gap-2">
                                <Button
                                    variant="outline"
                                    onClick={() => setStep('select')}
                                    className="flex-1 border-rose-200 dark:border-gray-600 text-slate-700 dark:text-gray-300 hover:bg-rose-50 dark:hover:bg-gray-800"
                                >
                                    Back
                                </Button>
                                <Button
                                    onClick={handleCropConfirm}
                                    className="flex-1 bg-rose-600 hover:bg-rose-700 dark:bg-blue-600 dark:hover:bg-blue-700 text-white"
                                >
                                    Confirm
                                </Button>
                            </div>
                        </div>
                    )}

                    {/* Step: Uploading */}
                    {step === 'uploading' && (
                        <div className="flex flex-col items-center justify-center py-8">
                            <Loader2 className="h-12 w-12 text-blue-400 animate-spin mb-4" />
                            <p className="text-gray-300">{immediateUpload ? 'Uploading photo...' : 'Processing...'}</p>
                        </div>
                    )}

                    {/* Step: Success */}
                    {step === 'success' && (
                        <div className="flex flex-col items-center justify-center py-8">
                            <div className="w-16 h-16 bg-green-500 rounded-full flex items-center justify-center mb-4">
                                <Check className="h-8 w-8 text-white" />
                            </div>
                            <p className="text-green-400 font-medium">
                                Photo Set Successfully!
                            </p>
                        </div>
                    )}

                    {/* Step: Error */}
                    {step === 'error' && (
                        <div className="space-y-4">
                            <div className="flex flex-col items-center justify-center py-4">
                                <div className="w-16 h-16 bg-red-500/20 rounded-full flex items-center justify-center mb-4">
                                    <X className="h-8 w-8 text-red-400" />
                                </div>
                                <p className="text-red-400 font-medium">Upload Failed</p>
                                <p className="text-gray-500 text-sm text-center mt-1">{error}</p>
                            </div>
                            <div className="flex gap-2">
                                <Button
                                    variant="outline"
                                    onClick={onClose}
                                    className="flex-1 border-gray-600 text-gray-300 hover:bg-gray-800"
                                >
                                    Cancel
                                </Button>
                                <Button
                                    onClick={() => setStep('crop')}
                                    className="flex-1 bg-blue-600 hover:bg-blue-700 text-white"
                                >
                                    Try Again
                                </Button>
                            </div>
                        </div>
                    )}
                </div>

                {/* Hidden canvas for cropping */}
                <canvas ref={canvasRef} className="hidden" />
            </DialogContent>
        </Dialog>
    );
}
