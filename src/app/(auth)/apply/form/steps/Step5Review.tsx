import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useAppName } from '@/hooks/useAppName';
import { ArrowLeft,Award,BookOpen,Calendar,CreditCard,Download,Loader2,Mail,MapPin,Send,Shield,User } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import React,{ useMemo,useRef } from 'react';
import { toast } from 'sonner';
import { ReviewStepProps } from './types';

export default function Step5Review({
  formData,
  handleInputChange,
  applicationState,
  handleSubmitApplication,
  declarationAgreed,
  setDeclarationAgreed,
  validateForm,
  submitting,
  useOnlinePayment,
  finalImageUrl,
  onPrev
}: ReviewStepProps) {
  const reviewRef = useRef<HTMLDivElement>(null);
  const appName = useAppName();

  // DPDP Act 2023 § 9: Determine accurately from DOB whether applicant is under 18
  const isMinorApplicant = useMemo(() => {
    if (formData?.dob) {
      const birth = new Date(formData.dob);
      if (!Number.isNaN(birth.getTime())) {
        const today = new Date();
        let years = today.getFullYear() - birth.getFullYear();
        const mDiff = today.getMonth() - birth.getMonth();
        if (mDiff < 0 || (mDiff === 0 && today.getDate() < birth.getDate())) {
          years--;
        }
        return years < 18;
      }
    }
    const parsedAge = Number(formData?.age);
    return Number.isFinite(parsedAge) && parsedAge > 0 && parsedAge < 18;
  }, [formData?.dob, formData?.age]);

  const minorConsentSatisfied = !isMinorApplicant || Boolean(formData?.parentalConsentAccepted);
  const canFinalize = Boolean(declarationAgreed && minorConsentSatisfied);

  const handleDownloadPdf = async () => {
    if (!declarationAgreed) return;
    try {
      if (!formData) return;

      const { default: jsPDF } = await import('jspdf');
      const pdf = new jsPDF('p', 'mm', 'a4');
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const currentYear = new Date().getFullYear();

      const margin = 14;
      const contentWidth = pageWidth - margin * 2;

      // Official university palette (restrained, print-ready)
      const navy: [number, number, number] = [15, 23, 42];
      const slateText: [number, number, number] = [51, 65, 85];
      const muted: [number, number, number] = [100, 116, 139];
      const border: [number, number, number] = [203, 213, 225];
      const cellTint: [number, number, number] = [248, 250, 252];
      const headerTint: [number, number, number] = [241, 245, 249];

      // Fetch university logo
      let logoBase64: string | null = null;
      try {
        logoBase64 = await new Promise<string>((resolve) => {
          const timer = setTimeout(() => resolve(''), 3000);
          const img = new window.Image();
          img.onload = () => {
            clearTimeout(timer);
            const canvas = document.createElement('canvas');
            canvas.width = 515;
            canvas.height = 204;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(img, 0, 0, 515, 204);
              resolve(canvas.toDataURL('image/png'));
            } else resolve('');
          };
          img.onerror = () => {
            clearTimeout(timer);
            resolve('');
          };
          img.src = '/adtu-new-logo.svg';
        });
      } catch (e) {
        console.warn('Logo fetch failed', e);
      }

      // Fetch applicant photo (clean passport rectangle)
      let photoBase64: string | null = null;
      if (finalImageUrl) {
        try {
          photoBase64 = await new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Image fetch timeout')), 3000);
            const img = new window.Image();
            if (!finalImageUrl.startsWith('blob:') && !finalImageUrl.startsWith('data:')) {
              img.setAttribute('crossOrigin', 'anonymous');
            }
            img.onload = () => {
              clearTimeout(timer);
              const canvas = document.createElement('canvas');
              const targetW = 300;
              const targetH = 360;
              canvas.width = targetW;
              canvas.height = targetH;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                const imgRatio = img.width / img.height;
                const boxRatio = targetW / targetH;
                let sx = 0, sy = 0, sw = img.width, sh = img.height;
                if (imgRatio > boxRatio) {
                  sw = img.height * boxRatio;
                  sx = (img.width - sw) / 2;
                } else {
                  sh = img.width / boxRatio;
                  sy = (img.height - sh) / 2;
                }
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, targetW, targetH);
                ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);
                resolve(canvas.toDataURL('image/jpeg', 0.92));
              } else reject(new Error('Canvas Error'));
            };
            img.onerror = () => {
              clearTimeout(timer);
              reject(new Error('Img Load Error'));
            };
            img.src = finalImageUrl;
          });
        } catch (e) {
          console.warn('Applicant photo failed:', e);
        }
      }

      const drawPageChrome = () => {
        // Formal outer page border
        pdf.setDrawColor(border[0], border[1], border[2]);
        pdf.setLineWidth(0.35);
        pdf.rect(8, 8, pageWidth - 16, pageHeight - 16);

        // Diagonal watermark behind content
        pdf.saveGraphicsState();
        pdf.setTextColor(238, 241, 245);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(42);
        pdf.text(appName, pageWidth / 2, pageHeight / 2 - 4, { align: 'center', angle: 35 } as any);
        pdf.setFontSize(30);
        pdf.text(String(currentYear), pageWidth / 2 + 6, pageHeight / 2 + 12, { align: 'center', angle: 35 } as any);
        pdf.restoreGraphicsState();
      };

      drawPageChrome();

      // 1. OFFICIAL LETTERHEAD
      let textX = margin;
      if (logoBase64) {
        pdf.addImage(logoBase64, 'PNG', margin, 13, 36, 14.5);
        textX = margin + 41;
      }

      pdf.setTextColor(navy[0], navy[1], navy[2]);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(17);
      pdf.text('Assam down town University', textX, 19.5);

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8);
      pdf.setTextColor(slateText[0], slateText[1], slateText[2]);
      pdf.text('Sankar Madhab Path, Gandhi Nagar, Panikhaiti, Guwahati, Assam - 781026', textX, 24.5);

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8.5);
      pdf.setTextColor(navy[0], navy[1], navy[2]);
      pdf.text(`${appName} — Official Transport Application Record`, textX, 29.5);

      // Right-aligned record metadata
      const generatedDate = new Date().toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      pdf.setTextColor(muted[0], muted[1], muted[2]);
      pdf.text(`Date: ${generatedDate}`, pageWidth - margin, 29.5, { align: 'right' });

      // Double horizontal rule under letterhead
      pdf.setDrawColor(navy[0], navy[1], navy[2]);
      pdf.setLineWidth(0.6);
      pdf.line(margin, 34, pageWidth - margin, 34);
      pdf.setLineWidth(0.2);
      pdf.line(margin, 35.4, pageWidth - margin, 35.4);

      let y = 42;

      // 2. APPLICANT SUMMARY BAND + PASSPORT PHOTO
      const photoW = 28;
      const photoH = 33.5;
      const photoX = pageWidth - margin - photoW;
      const infoW = contentWidth - photoW - 6;

      pdf.setFillColor(cellTint[0], cellTint[1], cellTint[2]);
      pdf.setDrawColor(border[0], border[1], border[2]);
      pdf.setLineWidth(0.25);
      pdf.rect(margin, y, infoW, photoH, 'FD');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.5);
      pdf.setTextColor(muted[0], muted[1], muted[2]);
      pdf.text('APPLICANT RECORD', margin + 4, y + 6);

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(15);
      pdf.setTextColor(navy[0], navy[1], navy[2]);
      const nameLines = pdf.splitTextToSize(formData.fullName || 'Student Name', infoW - 8);
      pdf.text(nameLines, margin + 4, y + 13.5);

      const metaY = y + 20.5;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9);
      pdf.setTextColor(navy[0], navy[1], navy[2]);
      pdf.text(`Enrollment ID: ${formData.enrollmentId || 'Pending'}`, margin + 4, metaY);

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(8.5);
      pdf.setTextColor(slateText[0], slateText[1], slateText[2]);
      pdf.text(`Student Email: ${formData.email || 'N/A'}`, margin + 4, metaY + 5.5);

      pdf.setFontSize(8);
      pdf.setTextColor(muted[0], muted[1], muted[2]);
      const acadLine = [formData.faculty, formData.semester ? `Semester ${formData.semester}` : ''].filter(Boolean).join('  |  ');
      if (acadLine) {
        pdf.text(pdf.splitTextToSize(acadLine, infoW - 8)[0], margin + 4, metaY + 10.5);
      }

      // Framed passport photo box
      pdf.setDrawColor(navy[0], navy[1], navy[2]);
      pdf.setLineWidth(0.3);
      pdf.setFillColor(255, 255, 255);
      pdf.rect(photoX, y, photoW, photoH, 'FD');
      if (photoBase64) {
        pdf.addImage(photoBase64, 'JPEG', photoX + 0.8, y + 0.8, photoW - 1.6, photoH - 1.6);
      } else {
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(7.5);
        pdf.setTextColor(muted[0], muted[1], muted[2]);
        pdf.text('Passport Photo', photoX + photoW / 2, y + photoH / 2, { align: 'center', baseline: 'middle' } as any);
      }

      y += photoH + 6;

      // Helper for formal bordered table sections
      const ensureSpace = (needed: number) => {
        if (y + needed > pageHeight - 28) {
          pdf.addPage();
          drawPageChrome();
          y = 18;
        }
      };

      const drawSectionTitle = (num: string, title: string) => {
        ensureSpace(14);
        pdf.setFillColor(navy[0], navy[1], navy[2]);
        pdf.rect(margin, y, contentWidth, 7, 'F');
        pdf.setTextColor(255, 255, 255);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(8.5);
        pdf.text(`${num}. ${title}`, margin + 3, y + 4.8);
        y += 7;
      };

      const drawTableRows = (rows: Array<{ label: string; value: string }[]>) => {
        rows.forEach((cols) => {
          const colW = contentWidth / cols.length;
          let maxLines = 1;
          const prepared = cols.map((c) => {
            const lines = pdf.splitTextToSize(String(c.value || '—'), colW - 6);
            if (lines.length > maxLines) maxLines = lines.length;
            return { ...c, lines };
          });
          const rowH = Math.max(10.5, 5.5 + maxLines * 4.2);
          ensureSpace(rowH);

          prepared.forEach((c, idx) => {
            const x = margin + idx * colW;
            pdf.setDrawColor(border[0], border[1], border[2]);
            pdf.setLineWidth(0.2);
            pdf.setFillColor(idx % 2 === 0 ? 255 : 252, idx % 2 === 0 ? 255 : 253, idx % 2 === 0 ? 255 : 254);
            pdf.rect(x, y, colW, rowH, 'FD');

            pdf.setFont('helvetica', 'bold');
            pdf.setFontSize(6.8);
            pdf.setTextColor(muted[0], muted[1], muted[2]);
            pdf.text(c.label.toUpperCase(), x + 3, y + 3.8);

            pdf.setFont('helvetica', 'normal');
            pdf.setFontSize(8.5);
            pdf.setTextColor(navy[0], navy[1], navy[2]);
            pdf.text(c.lines, x + 3, y + 7.8);
          });
          y += rowH;
        });
      };

      // Section 1: Personal Details
      drawSectionTitle('1', 'Personal & Contact Details');
      drawTableRows([
        [
          { label: 'Gender', value: formData.gender ? formData.gender.charAt(0).toUpperCase() + formData.gender.slice(1).toLowerCase() : '—' },
          { label: 'Date of Birth', value: formData.dob || '—' },
          { label: 'Blood Group', value: formData.bloodGroup || '—' },
        ],
        [
          { label: 'Phone Number', value: formData.phoneNumber || '—' },
          { label: 'Alternate Phone', value: formData.alternatePhone || '—' },
        ],
        [
          { label: 'Parent / Guardian Name', value: formData.parentName || '—' },
          { label: 'Guardian Phone', value: formData.parentPhone || '—' },
        ],
        [
          { label: 'Residential Address', value: formData.address || '—' },
        ],
      ]);

      y += 5;

      // Section 2: Academic & Transport Details
      drawSectionTitle('2', 'Academic & Transport Assignment');
      drawTableRows([
        [
          { label: 'Faculty', value: formData.faculty || '—' },
          { label: 'Department', value: formData.department || '—' },
        ],
        [
          { label: 'Semester', value: formData.semester || '—' },
          { label: 'Shift', value: formData.shift || '—' },
        ],
        [
          { label: 'Assigned Route', value: formData.routeId ? formData.routeId.replace(/_/g, ' ') : '—' },
          { label: 'Bus Assigned', value: formData.busAssigned || formData.busId || '—' },
          { label: 'Pick-up Point', value: formData.stop_name || '—' },
        ],
      ]);

      y += 5;

      // Section 3: Subscription & Payment Details
      const expiry = formData.sessionInfo.validUntil
        ? new Date(formData.sessionInfo.validUntil).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
        : 'Pending approval';
      const paymentModeLabel = formData.paymentInfo.paymentMode
        ? formData.paymentInfo.paymentMode.charAt(0).toUpperCase() + formData.paymentInfo.paymentMode.slice(1)
        : 'N/A';
      const payInfo: any = formData.paymentInfo;
      const paidDate = payInfo.paymentTime || payInfo.paidAt;

      const paymentRows: Array<{ label: string; value: string }[]> = [
        [
          { label: 'Academic Session', value: `${formData.sessionInfo.sessionStartYear || '—'} - ${formData.sessionInfo.sessionEndYear || '—'}` },
          { label: 'Duration', value: `${formData.sessionInfo.durationYears || 1} Year(s)` },
          { label: 'Valid Until', value: expiry },
        ],
        [
          { label: 'Payment Mode', value: paymentModeLabel },
          { label: 'Amount Paid', value: formData.paymentInfo.amountPaid ? `INR ${Number(formData.paymentInfo.amountPaid).toLocaleString('en-IN')}` : '—' },
          { label: 'Payment Date', value: paidDate ? new Date(paidDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—' },
        ],
      ];

      if (formData.paymentInfo.paymentMode === 'online') {
        paymentRows.push([
          { label: 'Order ID', value: payInfo.razorpayOrderId || '—' },
          { label: 'Transaction ID', value: payInfo.razorpayPaymentId || payInfo.paymentReference || '—' },
        ]);
      } else if (formData.paymentInfo.paymentReference) {
        paymentRows.push([
          { label: 'Transaction Reference', value: payInfo.paymentReference },
        ]);
      }

      drawSectionTitle('3', 'Subscription & Payment Details');
      drawTableRows(paymentRows);

      y += 6;

      // Section 4: Official Declaration & Signature Block
      ensureSpace(40);
      pdf.setFillColor(headerTint[0], headerTint[1], headerTint[2]);
      pdf.setDrawColor(border[0], border[1], border[2]);
      pdf.setLineWidth(0.25);
      pdf.rect(margin, y, contentWidth, 18, 'FD');

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7.5);
      pdf.setTextColor(navy[0], navy[1], navy[2]);
      pdf.text('DECLARATION', margin + 3, y + 5);

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.8);
      pdf.setTextColor(slateText[0], slateText[1], slateText[2]);
      const dTxt = 'I hereby declare that all information furnished above is true, complete, and accurate to the best of my knowledge. I understand that any misrepresentation may lead to cancellation of my university transport privileges.';
      pdf.text(pdf.splitTextToSize(dTxt, contentWidth - 6), margin + 3, y + 9.5);

      y += 28;
      // Signature lines
      pdf.setDrawColor(slateText[0], slateText[1], slateText[2]);
      pdf.setLineWidth(0.25);
      pdf.line(margin, y, margin + 58, y);
      pdf.line(pageWidth - margin - 58, y, pageWidth - margin, y);

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      pdf.setTextColor(muted[0], muted[1], muted[2]);
      pdf.text('Applicant Signature', margin, y + 4.2);
      pdf.text('Authorized Transport Officer', pageWidth - margin - 58, y + 4.2);

      // Official footer on every page
      const totalPages = pdf.getNumberOfPages();
      const formattedTimestamp = new Date().toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
      for (let i = 1; i <= totalPages; i++) {
        pdf.setPage(i);
        pdf.setDrawColor(border[0], border[1], border[2]);
        pdf.setLineWidth(0.2);
        pdf.line(margin, pageHeight - 18, pageWidth - margin, pageHeight - 18);

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(6.8);
        pdf.setTextColor(muted[0], muted[1], muted[2]);
        pdf.text(`Generated: ${formattedTimestamp}`, margin, pageHeight - 13.5);
        pdf.text(`© ${currentYear} Assam down town University — ${appName}`, pageWidth / 2, pageHeight - 13.5, { align: 'center' });
        pdf.text(`Page ${i} of ${totalPages}`, pageWidth - margin, pageHeight - 13.5, { align: 'right' });
      }

      pdf.save(`AdtU_Application_${(formData.fullName || 'Student').replace(/\s+/g, '_')}.pdf`);
    } catch (error) {
      console.error('PDF Error:', error);
      window.print();
    }
  };

  const ReviewSection = ({ title, icon: Icon, children }: { title: string, icon: any, children: React.ReactNode }) => (
    <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800/50 first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2 mb-4">
        <div className="p-1.5 bg-rose-50 dark:bg-blue-500/10 rounded-lg">
          <Icon className="w-4 h-4 text-rose-600 dark:text-blue-400" />
        </div>
        <h3 className="text-sm font-bold uppercase tracking-wider text-slate-700 dark:text-slate-400">{title}</h3>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4">
        {children}
      </div>
    </div>
  );

  const DetailItem = ({ label, value }: { label: string, value: string | number | undefined }) => (
    <div className="space-y-1 group">
      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-500 group-hover:text-rose-600 dark:group-hover:text-blue-400/80 transition-colors">{label}</p>
      <p className="text-sm font-semibold text-slate-900 dark:text-slate-200 border-b border-transparent group-hover:border-rose-200 dark:group-hover:border-slate-800 pb-1 transition-all">{value || 'Not Provided'}</p>
    </div>
  );

  return (
    <div className="space-y-6 flex-1 flex flex-col">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white mb-1">Review & Submit</h2>
          <p className="text-xs text-slate-600 dark:text-slate-500 font-medium">Please verify all your details are correct before finally submitting the form.</p>
        </div>
      </div>

      {/* Review Content Container (Captured by html2canvas) */}
      <div
        ref={reviewRef}
        className="space-y-8 md:space-y-10 relative"
      >
        {/* Header with Image - Unboxed Clean Profile Header */}
        <div className="flex flex-col sm:flex-row gap-5 sm:gap-8 items-center sm:items-start relative z-10 pb-6 border-b border-slate-200 dark:border-slate-800/60">
          <div className="relative group shrink-0">
            <div className="relative w-24 h-24 sm:w-32 sm:h-32 md:w-36 md:h-36 rounded-full overflow-hidden border-4 border-white dark:border-slate-800 shadow-lg bg-rose-100 dark:bg-slate-900 flex items-center justify-center">
              {finalImageUrl ? (
                <Image
                  src={finalImageUrl}
                  alt="Student Photo"
                  fill
                  unoptimized
                  className="object-cover transition-transform duration-300 group-hover:scale-105"
                />
              ) : (
                <User className="w-12 h-12 sm:w-16 sm:h-16 text-rose-400 dark:text-slate-700" />
              )}
            </div>
            <div className="absolute bottom-0.5 right-0.5 bg-rose-600 dark:bg-blue-600 text-white p-1.5 sm:p-2 rounded-full shadow-md border-2 border-white dark:border-[#0c0e1a]">
              <Shield className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            </div>
          </div>

          <div className="flex-1 min-w-0 space-y-3 text-center sm:text-left">
            <div>
              <p className="text-[10px] font-black uppercase tracking-[0.2em] text-rose-600 dark:text-blue-400 mb-1">Student Application</p>
              <h1 className="text-2xl sm:text-3xl md:text-4xl font-black text-slate-900 dark:text-white leading-tight break-words">
                {formData.fullName || 'Full Name'}
              </h1>
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-center justify-center sm:justify-start gap-2 sm:gap-4 mt-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400 break-all">
                  <Mail className="w-3.5 h-3.5 text-rose-500 dark:text-blue-400 shrink-0" />
                  <span>{formData.email}</span>
                </div>
                {formData.enrollmentId && (
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-400">
                    <span>{formData.enrollmentId}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2 justify-center sm:justify-start">
              {formData.faculty && (
                <Badge variant="outline" className="bg-rose-50 dark:bg-indigo-500/5 border-rose-200 dark:border-indigo-500/20 text-rose-700 dark:text-indigo-300 font-bold px-3 py-1 text-[10px] uppercase">
                  {formData.faculty}
                </Badge>
              )}
              {formData.semester && (
                <Badge variant="outline" className="bg-amber-50 dark:bg-blue-500/5 border-amber-200 dark:border-blue-500/20 text-amber-800 dark:text-blue-300 font-bold px-3 py-1 text-[10px] uppercase">
                  Semester {formData.semester}
                </Badge>
              )}
            </div>
          </div>
        </div>

        {/* Sections */}
        <div className="space-y-12 relative z-10">
          <ReviewSection title="Personal Details" icon={User}>
            <DetailItem label="Gender" value={formData.gender ? formData.gender.charAt(0).toUpperCase() + formData.gender.slice(1) : ''} />
            <DetailItem label="Date of Birth" value={formData.dob} />
            <DetailItem label="Blood Group" value={formData.bloodGroup} />
            <DetailItem label="Emergency Phone" value={formData.alternatePhone} />
            <DetailItem label="Parent / Guardian" value={formData.parentName} />
            <DetailItem label="Parent Phone" value={formData.parentPhone} />
            <div className="md:col-span-2">
              <DetailItem label="Permanent Address" value={formData.address} />
            </div>
          </ReviewSection>

          <ReviewSection title="Academic Information" icon={BookOpen}>
            <DetailItem label="Department" value={formData.department} />
            <DetailItem label="Enrollment ID" value={formData.enrollmentId} />
            <DetailItem label="Faculty" value={formData.faculty} />
            <DetailItem label="Current Semester" value={formData.semester} />
          </ReviewSection>

          <ReviewSection title="Transportation Selection" icon={MapPin}>
            <DetailItem label="Selected Route" value={formData.routeId ? formData.routeId.charAt(0).toUpperCase() + formData.routeId.slice(1).replace(/_/g, '-') : 'Not Selected'} />
            <DetailItem label="Pick-up Point" value={formData.stop_name ? formData.stop_name.charAt(0).toUpperCase() + formData.stop_name.slice(1) : 'Not Selected'} />
            <DetailItem label="Bus Selected" value={formData.busAssigned || (formData.busId ? formData.busId.charAt(0).toUpperCase() + formData.busId.slice(1).replace(/_/g, '-') : 'Not Selected')} />
            <DetailItem label="Shift Time" value={formData.shift} />
          </ReviewSection>

          <ReviewSection title="Service Period" icon={Calendar}>
            <DetailItem label="Academic Session" value={`${formData.sessionInfo.sessionStartYear} - ${formData.sessionInfo.sessionEndYear}`} />
            <DetailItem label="Duration" value={`${formData.sessionInfo.durationYears} Year(s)`} />
            <DetailItem label="Payment Mode" value={formData.paymentInfo.paymentMode ? formData.paymentInfo.paymentMode.charAt(0).toUpperCase() + formData.paymentInfo.paymentMode.slice(1) : 'Not Done'} />
            <DetailItem 
              label="Expiry Date" 
              value={formData.sessionInfo.validUntil 
                ? new Date(formData.sessionInfo.validUntil).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) 
                : 'Set after approval'} 
            />
          </ReviewSection>

          {formData.paymentInfo.paymentMode === 'online' && (
            <ReviewSection title="Online Payment Details" icon={CreditCard}>
              <DetailItem label="Order ID" value={(formData.paymentInfo as any).razorpayOrderId || 'N/A'} />
              <DetailItem label="Transaction ID" value={(formData.paymentInfo as any).razorpayPaymentId || formData.paymentInfo.paymentReference || 'N/A'} />
              <DetailItem
                label="Amount Paid"
                value={formData.paymentInfo.amountPaid ? `₹${Number(formData.paymentInfo.amountPaid).toLocaleString('en-IN')}` : 'N/A'}
              />
              <DetailItem
                label="Payment Date & Time"
                value={(formData.paymentInfo as any).paymentTime || formData.paymentInfo.paidAt
                  ? new Date((formData.paymentInfo as any).paymentTime || formData.paymentInfo.paidAt).toLocaleString('en-IN', {
                      dateStyle: 'medium',
                      timeStyle: 'short'
                    })
                  : 'N/A'
                }
              />
            </ReviewSection>
          )}

          {formData.paymentInfo.paymentMode === 'offline' && (formData.paymentInfo.paymentReference || formData.paymentInfo.paidAt || formData.paymentInfo.paymentEvidenceProvided) && (
            <ReviewSection title="Offline Payment Details" icon={CreditCard}>
              <DetailItem label="Transaction ID" value={formData.paymentInfo.paymentReference || 'N/A'} />
              <DetailItem 
                label="Payment Date & Time" 
                value={formData.paymentInfo.paidAt 
                  ? new Date(formData.paymentInfo.paidAt).toLocaleString('en-IN', {
                      dateStyle: 'medium',
                      timeStyle: 'short'
                    })
                  : 'N/A'
                } 
              />
            </ReviewSection>
          )}
        </div>

        {/* Watermark/Footer for PDF */}
        <div className="pt-8 border-t border-slate-200 dark:border-slate-800/30 hidden md:flex justify-between items-center text-[10px] text-slate-500 dark:text-slate-600 font-bold uppercase tracking-widest">
          <span>Assam Down Town University - Bus Services</span>
          <div className="flex items-center gap-2">
            <Shield className="w-3 h-3" />
            <span>Digital Application Proof</span>
          </div>
        </div>
      </div>

      <div className="pt-2 space-y-3">
        {isMinorApplicant && (
          <div
            onClick={(e) => {
              const target = e.target as HTMLElement;
              if (target.closest('button[role="checkbox"]') || target.closest('label') || target.closest('a')) {
                return;
              }
              handleInputChange('parentalConsentAccepted', !Boolean(formData.parentalConsentAccepted));
            }}
            className="flex items-start space-x-3 bg-amber-50/90 dark:bg-amber-500/10 p-4 sm:p-6 rounded-2xl border border-amber-300/80 dark:border-amber-500/30 transition-colors hover:bg-amber-100/70 dark:hover:bg-amber-500/15 cursor-pointer select-none"
          >
            <Checkbox
              id="parental-consent"
              checked={Boolean(formData.parentalConsentAccepted)}
              onCheckedChange={(checked: boolean) => {
                handleInputChange('parentalConsentAccepted', Boolean(checked));
              }}
              className="mt-1.5 border-amber-500 dark:border-amber-400 bg-white dark:bg-slate-950/80 data-[state=checked]:bg-amber-600 data-[state=checked]:border-amber-600 h-5 w-5 rounded-md transition-colors focus-visible:ring-amber-500 focus-visible:ring-offset-0 focus-visible:ring-2 cursor-pointer"
            />
            <div className="grid gap-1.5 leading-tight">
              <label htmlFor="parental-consent" className="text-sm font-bold text-amber-950 dark:text-amber-200 cursor-pointer select-none">
                Parent / Guardian Consent Self-Declaration (Under-18 Applicant)
              </label>
              <p className="text-xs text-amber-900/90 dark:text-amber-200/80 leading-relaxed font-medium">
                I declare that my parent or lawful guardian ({formData.parentName || 'Parent/Guardian'}, {formData.parentPhone || 'phone provided above'}) has reviewed this application and consented to Assam down town University processing my personal and transit data for university bus services. Note: This self-declaration is recorded with a timestamp and may require independent parent/guardian verification by the university Transport Office before activation.
              </p>
            </div>
          </div>
        )}

        <div 
          onClick={(e) => {
            const target = e.target as HTMLElement;
            // If click is on the checkbox itself, label, or policy link, let standard event behavior handle it
            if (target.closest('button[role="checkbox"]') || target.closest('label') || target.closest('a')) {
              return;
            }
            
            const currentChecked = formData.declarationAccepted;
            const newChecked = !currentChecked;
            if (newChecked) {
              if (!validateForm()) return;
              handleInputChange('declarationAccepted', true);
              setDeclarationAgreed(true);
            } else {
              handleInputChange('declarationAccepted', false);
              setDeclarationAgreed(false);
            }
          }}
          className="flex items-start space-x-3 bg-slate-50 dark:bg-blue-500/5 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-blue-500/20 transition-colors hover:bg-slate-100/80 dark:hover:bg-blue-500/10 cursor-pointer select-none"
        >
          <Checkbox
            id="declaration"
            checked={formData.declarationAccepted}
            onCheckedChange={(checked: boolean) => {
              if (checked) {
                if (!validateForm()) return;
                handleInputChange('declarationAccepted', true);
                setDeclarationAgreed(true);
              } else {
                handleInputChange('declarationAccepted', false);
                setDeclarationAgreed(false);
              }
            }}
            className="mt-1.5 border-rose-400 dark:border-blue-500 bg-white dark:bg-slate-950/80 hover:border-rose-500 dark:hover:border-blue-400 data-[state=checked]:bg-rose-600 data-[state=checked]:border-rose-600 dark:data-[state=checked]:bg-blue-600 dark:data-[state=checked]:border-blue-600 h-5 w-5 rounded-md transition-colors focus-visible:ring-rose-500 dark:focus-visible:ring-blue-500 focus-visible:ring-offset-0 focus-visible:ring-2 cursor-pointer"
          />
          <div className="grid gap-1.5 leading-tight">
            <label htmlFor="declaration" className="text-sm font-bold text-slate-900 dark:text-slate-200 cursor-pointer select-none">
              Final Declaration
            </label>
            <p className="text-xs text-slate-600 dark:text-slate-500 leading-relaxed font-medium">
              I certify that the information provided above is true and accurate to the best of my knowledge, and I agree to the{' '}
              <Link
                href="/terms-and-conditions"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-rose-700 dark:text-blue-400 hover:text-rose-800 dark:hover:text-blue-300"
              >
                Terms &amp; Conditions
              </Link>{' '}
              and{' '}
              <Link
                href="/privacy-policy"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-rose-700 dark:text-blue-400 hover:text-rose-800 dark:hover:text-blue-300"
              >
                Privacy Policy
              </Link>
              . I understand that any false statement may result in the immediate cancellation of my bus service privileges.
            </p>
          </div>
        </div>
      </div>

      <div className="mt-auto pt-6 border-t border-slate-200 dark:border-slate-800/50 flex flex-col sm:flex-row justify-between gap-4">
        <Button
          onClick={onPrev}
          variant="outline"
          className="border-slate-200 dark:border-slate-800 bg-white dark:bg-transparent hover:bg-slate-50 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white h-11 px-5 font-semibold rounded-xl transition-colors flex items-center gap-2"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Button>

        <div className="flex flex-col sm:flex-row gap-3">
          <Button
            variant="outline"
            onClick={() => {
              if (!minorConsentSatisfied) {
                toast.error("Please confirm Parent / Guardian Consent (required for applicants under 18).");
                return;
              }
              if (!declarationAgreed) {
                toast.error("Please read and accept the final declaration checkbox to enable PDF download.");
                return;
              }
              handleDownloadPdf();
            }}
            className={`border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 h-11 px-6 font-semibold rounded-xl transition-colors flex items-center gap-2 ${!canFinalize ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            <Download className="w-4 h-4" />
            Download PDF
          </Button>

          <Button
            onClick={() => {
              if (!minorConsentSatisfied) {
                toast.error("Please confirm Parent / Guardian Consent (required for applicants under 18).");
                return;
              }
              if (!declarationAgreed) {
                toast.error("Please read and accept the final declaration checkbox before submitting your application.");
                return;
              }
              handleSubmitApplication();
            }}
            disabled={submitting}
            className={`bg-rose-600 hover:bg-rose-700 dark:bg-blue-600 dark:hover:bg-blue-500 text-white font-semibold h-11 px-8 rounded-xl transition-colors flex items-center gap-2 group ${!canFinalize ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            {submitting ? (
              <><Loader2 className="h-5 w-5 animate-spin" /> Finalizing...</>
            ) : (
              <><Send className="h-4 w-4 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" /> Submit Application</>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
