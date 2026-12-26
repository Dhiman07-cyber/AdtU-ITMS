import { cn } from '@/lib/utils';
import { Check } from 'lucide-react';
import { memo } from 'react';

export interface StepInfo {
  num: number;
  title: string;
}

interface FormStepperProps {
  steps: StepInfo[];
  currentStep: number;
  onStepClick: (step: number) => void;
  vertical?: boolean;
  isStepComplete?: (step: number) => boolean;
  completedSteps?: Readonly<Partial<Record<number, boolean>>>;
  visitedSteps?: number[];
}

function FormStepper({
  steps, 
  currentStep, 
  onStepClick, 
  vertical = false,
  isStepComplete = () => false,
  completedSteps,
  visitedSteps = []
}: FormStepperProps) {
  if (vertical) {
    return (
      <div className="w-full h-full flex flex-col pt-8">
        <div className="flex flex-col gap-12 relative">
          {/* Connecting lines container - Vertical */}
          <div className="absolute left-[20px] sm:left-[24px] top-0 bottom-0 w-0.5 z-0 bg-rose-200/80 dark:bg-slate-800 rounded-full overflow-hidden">
            <div 
              className="w-full bg-emerald-500 transition-[height] duration-300 ease-out"
              style={{ height: `${((currentStep - 1) / (steps.length - 1)) * 100}%` }}
            />
          </div>

          {/* Steps */}
          {steps.map((step) => {
            const isFullyCompleted = completedSteps?.[step.num] ?? isStepComplete(step.num);
            const hasBeenVisited = visitedSteps.includes(step.num);
            const isActive = step.num === currentStep;
            const shouldShowAsVisited = hasBeenVisited;

            return (
              <div 
                key={step.num} 
                className="relative z-10 flex items-center gap-4 cursor-pointer group"
                onClick={() => onStepClick(step.num)}
              >
                {/* Circle container */}
                <div 
                  className={cn(
                    "w-10 h-10 sm:w-12 sm:h-12 rounded-full flex items-center justify-center text-sm font-bold transition-[background-color,color,border-color,box-shadow,transform] duration-200 shadow-md flex-shrink-0",
                    isFullyCompleted 
                      ? "bg-emerald-500 text-white hover:bg-emerald-600 scale-100 shadow-emerald-500/20" 
                      : isActive 
                        ? "bg-rose-600 text-white border-4 border-rose-100 ring-2 ring-rose-500 ring-offset-2 ring-offset-[#FFF6F3] dark:bg-white dark:text-slate-900 dark:border-slate-900 dark:ring-blue-500 dark:ring-offset-slate-950 scale-105" 
                        : shouldShowAsVisited
                          ? "bg-rose-100 text-rose-700 border border-rose-300 hover:bg-rose-200 dark:bg-blue-600 dark:text-white dark:border-blue-400 dark:hover:bg-blue-500"
                          : "bg-rose-50 text-slate-500 border border-rose-200 hover:bg-rose-100 hover:text-slate-900 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700 dark:hover:bg-slate-700 dark:hover:text-white"
                  )}
                >
                  {isFullyCompleted ? <Check className="w-5 h-5 sm:w-6 sm:h-6" strokeWidth={3} /> : step.num}
                </div>

                {/* Step Title and Status */}
                <div className="flex flex-col">
                  <span 
                    className={cn(
                      "text-[10px] sm:text-[11px] font-bold tracking-widest uppercase transition-colors duration-300",
                      isFullyCompleted ? "text-emerald-600 dark:text-emerald-500/80" : isActive ? "text-rose-600 dark:text-blue-400" : shouldShowAsVisited ? "text-rose-500/80 dark:text-blue-300/70" : "text-slate-500"
                    )}
                  >
                    Step {step.num}
                  </span>
                  <span 
                    className={cn(
                      "text-xs sm:text-sm font-bold transition-colors duration-300 whitespace-nowrap",
                      isActive ? "text-slate-900 dark:text-white" : isFullyCompleted ? "text-slate-700 dark:text-slate-300" : shouldShowAsVisited ? "text-slate-600 dark:text-slate-400" : "text-slate-500 group-hover:text-slate-900 dark:group-hover:text-slate-200"
                    )}
                  >
                    {step.title}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Default Horizontal Layout
  const activeStepInfo = steps.find((s) => s.num === currentStep);

  return (
    <div className="w-full max-w-4xl mx-auto px-2 sm:px-6 md:mb-12">
      <div className="flex items-center justify-between relative">
        {/* Connecting lines container */}
        <div className="absolute left-[4%] right-[4%] top-1/2 -translate-y-1/2 h-0.5 z-0 flex rounded-full overflow-hidden bg-rose-200/80 dark:bg-slate-800">
          <div 
            className="h-full bg-emerald-500 transition-[width] duration-300 ease-out"
            style={{ width: `${((currentStep - 1) / (steps.length - 1)) * 100}%` }}
          />
        </div>

        {/* Steps */}
        {steps.map((step) => {
          const isFullyCompleted = completedSteps?.[step.num] ?? isStepComplete(step.num);
          const hasBeenVisited = visitedSteps.includes(step.num);
          const isActive = step.num === currentStep;
          const shouldShowAsVisited = hasBeenVisited;

          return (
            <button
              type="button"
              key={step.num}
              className="relative z-10 flex flex-col items-center gap-2 cursor-pointer group bg-transparent border-0 p-0 focus:outline-none"
              onClick={() => onStepClick(step.num)}
            >
              {/* Circle container */}
              <div 
                className={cn(
                  "w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center text-xs sm:text-sm font-bold transition-[background-color,color,border-color,box-shadow,transform] duration-200 shadow-sm",
                  isFullyCompleted 
                    ? "bg-emerald-500 text-white hover:bg-emerald-600 scale-100 shadow-emerald-500/20" 
                    : isActive 
                      ? "bg-rose-600 text-white border-2 sm:border-4 border-rose-100 ring-2 ring-rose-500 ring-offset-2 ring-offset-[#FFF6F3] dark:bg-white dark:text-slate-900 dark:border-slate-900 dark:ring-blue-500 dark:ring-offset-slate-950 scale-105" 
                      : shouldShowAsVisited
                        ? "bg-rose-100 text-rose-700 border border-rose-300 hover:bg-rose-200 dark:bg-blue-600 dark:text-white dark:border-blue-400 dark:hover:bg-blue-500"
                        : "bg-rose-50 text-slate-500 border border-rose-200 hover:bg-rose-100 hover:text-slate-900 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700 dark:hover:bg-slate-700 dark:hover:text-white"
                )}
              >
                {isFullyCompleted ? <Check className="w-5 h-5" strokeWidth={3} /> : step.num}
              </div>

              {/* Desktop Step Title */}
              <div className="hidden md:block absolute -bottom-7 left-1/2 -translate-x-1/2 w-max text-center transition-opacity duration-200 pointer-events-none">
                <span 
                  className={cn(
                    "text-[11px] font-bold tracking-wide transition-colors duration-300 whitespace-nowrap",
                    isFullyCompleted ? "text-emerald-600 dark:text-emerald-500" : isActive ? "text-rose-600 dark:text-white" : shouldShowAsVisited ? "text-rose-500/80 dark:text-blue-300/80" : "text-slate-500 group-hover:text-slate-900 dark:group-hover:text-slate-300"
                  )}
                >
                  {step.title}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Mobile Active Step Title — centered below circles so it never overflows */}
      {activeStepInfo && (
        <div className="md:hidden mt-3 text-center">
          <span className="text-[11px] font-bold tracking-wide text-rose-600 dark:text-blue-400">
            Step {activeStepInfo.num}: {activeStepInfo.title}
          </span>
        </div>
      )}
    </div>
  );
}

export default memo(FormStepper);
