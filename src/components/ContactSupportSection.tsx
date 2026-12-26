import { safeMailtoHref, safeTelHref } from '@/lib/security/url-sanitizer';
import { ArrowLeft, Clock, Mail, MapPin, MessageCircle, Phone } from 'lucide-react';
import Link from 'next/link';

interface ContactSupportSectionProps {
  title?: string;
  subtitle?: string;
  supportEmail?: string;
  phone?: string;
  officeHours?: string;
  address?: string;
  compact?: boolean;
}

export default function ContactSupportSection({
  title = 'Contact & Support',
  subtitle = "Get in touch with our transport support team. We're here to help with all your transportation needs.",
  supportEmail = 'transport-support@adtu.edu.in',
  phone = '+91 93657 71454',
  officeHours = 'Mon–Fri, 09:00–17:00 IST',
  address = 'ADTU Campus, Guwahati, Assam',
  compact = false,
}: ContactSupportSectionProps) {
  const supportMailHref = safeMailtoHref(supportEmail);
  const supportPhoneHref = safeTelHref(phone);

  return (
    <section className={compact ? 'w-full max-w-4xl mx-auto px-4 py-6' : 'w-full'}>
      <div className="mb-6 sm:mb-8 space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <h2 className={compact
            ? 'text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white'
            : 'text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white'}
          >
            {title}
          </h2>

          {!compact && (
            <Link
              href="/apply/form"
              className="inline-flex items-center gap-1 text-xs font-semibold text-rose-600 dark:text-blue-400 hover:underline shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back</span>
            </Link>
          )}
        </div>
        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 max-w-2xl leading-relaxed">
          {subtitle}
        </p>
      </div>

      {/* Clean 2-column support layout */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6 items-start">
        {/* Left: Direct Contact Details List */}
        <div className="lg:col-span-3 bg-white dark:bg-[#0c0e1a] border border-rose-200/70 dark:border-white/10 rounded-2xl divide-y divide-rose-100 dark:divide-white/10">
          <div className="p-4 sm:p-5 flex items-start gap-3.5">
            <Mail className="h-4 w-4 text-rose-600 dark:text-blue-400 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-white">Email Support</p>
              <a
                href={supportMailHref ?? undefined}
                className="text-xs sm:text-sm text-rose-600 dark:text-blue-400 font-medium hover:underline break-all"
              >
                {supportEmail}
              </a>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Typically replies within 24 hours</p>
            </div>
          </div>

          <div className="p-4 sm:p-5 flex items-start gap-3.5">
            <Phone className="h-4 w-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-white">Phone Support</p>
              <a
                href={supportPhoneHref ?? undefined}
                className="text-xs sm:text-sm text-emerald-700 dark:text-emerald-400 font-medium hover:underline"
              >
                {phone}
              </a>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Available during office hours</p>
            </div>
          </div>

          <div className="p-4 sm:p-5 flex items-start gap-3.5">
            <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-white">Office Hours</p>
              <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 font-medium">{officeHours}</p>
            </div>
          </div>

          <div className="p-4 sm:p-5 flex items-start gap-3.5">
            <MapPin className="h-4 w-4 text-rose-600 dark:text-rose-400 mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-white">Transport Office</p>
              <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 font-medium">{address}</p>
            </div>
          </div>
        </div>

        {/* Right: Immediate Help Actions */}
        <div className="lg:col-span-2 bg-white dark:bg-[#0c0e1a] border border-rose-200/70 dark:border-white/10 rounded-2xl p-5 sm:p-6 space-y-4">
          <div>
            <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
              Need Immediate Help?
            </h3>
            <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Reach our transport office directly for urgent application, route, or payment queries.
            </p>
          </div>

          <div className="flex flex-col gap-2.5 pt-1">
            <a
              href={supportMailHref ?? undefined}
              className="w-full px-4 py-2.5 bg-rose-600 hover:bg-rose-700 dark:bg-blue-600 dark:hover:bg-blue-500 text-white rounded-xl text-xs sm:text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2"
            >
              <MessageCircle className="h-4 w-4" />
              Email Us
            </a>
            <a
              href={supportPhoneHref ?? undefined}
              className="w-full px-4 py-2.5 bg-rose-50/70 dark:bg-white/5 border border-rose-200 dark:border-white/15 text-slate-800 dark:text-white hover:bg-rose-100/70 dark:hover:bg-white/10 rounded-xl text-xs sm:text-sm font-semibold transition-colors inline-flex items-center justify-center gap-2"
            >
              <Phone className="h-4 w-4" />
              Call Us
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
