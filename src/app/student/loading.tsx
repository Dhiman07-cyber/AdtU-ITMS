import Image from 'next/image';

export default function StudentLoading() {
  return (
    <div className="fixed inset-0 z-50 h-dvh w-dvw flex flex-col items-center justify-center bg-[#FFF6F3] dark:bg-[#0a0f1f] px-4">
      <div className="relative flex items-center justify-center">
        <Image
          src="/adtu-new-logo.svg"
          alt="Assam down town University"
          width={180}
          height={64}
          priority
          className="h-14 sm:h-16 w-auto animate-pulse motion-reduce:animate-none"
        />
      </div>
    </div>
  );
}
