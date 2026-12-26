import ApplyFormNavbar from '@/components/ApplyFormNavbar';
import ContactSupportSection from '@/components/ContactSupportSection';
import Footer from '@/components/Footer';
import { getDeadlineConfig } from '@/lib/deadline-config-service';

export default async function ContactPage() {
  let config: any = null;

  try {
    config = await getDeadlineConfig();
  } catch (e) {
    console.error('Error reading deadline config on server:', e);
  }

  const title = config?.landingPage?.contactTitle || 'Contact & Support';
  const subtitle = config?.landingPage?.contactSubtitle || "Get in touch with our transport support team. We're here to help with all your transportation needs.";
  const supportEmail = config?.contactInfo?.email || 'transport-support@adtu.edu.in';
  const phone = config?.contactInfo?.phone || '+91 93657 71454';
  const officeHours = config?.contactInfo?.officeHours || 'Mon–Fri, 09:00–17:00 IST';
  const address = config?.contactInfo?.address || 'ADTU Campus, Guwahati, Assam';

  return (
    <div className="min-h-screen bg-[#FFF6F3] dark:bg-[#05060e] text-slate-900 dark:text-white overflow-x-hidden flex flex-col transition-colors duration-200">
      <ApplyFormNavbar />

      <main className="flex-1 max-w-[70rem] w-full mx-auto px-4 sm:px-6 pt-24 sm:pt-28 pb-10">
        <ContactSupportSection
          title={title}
          subtitle={subtitle}
          supportEmail={supportEmail}
          phone={phone}
          officeHours={officeHours}
          address={address}
        />

        {/* Map Location Section */}
        <div className="mt-8 sm:mt-10">
          <div className="overflow-hidden border border-rose-200/70 dark:border-white/10 rounded-2xl shadow-sm bg-white dark:bg-[#0c0e1a] p-2 w-full h-[320px] sm:h-[420px]">
            <iframe
              src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d7159.685260480084!2d91.85270905494689!3d26.201797052099195!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x375af77400000001%3A0xfa44ca580f29ec15!2sAssam%20down%20town%20University!5e0!3m2!1sen!2sin!4v1782052683498!5m2!1sen!2sin"
              width="100%"
              height="100%"
              style={{ border: 0 }}
              allowFullScreen
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
              className="w-full h-full rounded-xl"
            />
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
}
