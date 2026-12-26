import RouteSelectionSection from '@/components/RouteSelectionSection';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from '@/components/ui/select';
import { ArrowLeft,ArrowRight } from 'lucide-react';
import { BusStepProps } from './types';

export default function Step3Bus({
  formData,
  handleInputChange,
  onNext,
  onPrev,
  routes,
  buses,
  setCapacityCheckResult,
  handleRefChange,
  applicationState,
  onClear
}: BusStepProps) {
  return (
    <div className="space-y-8 flex-1 flex flex-col">
      <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800/40 pb-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white mb-1">Bus Details</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">Select your preferred route, stop, and bus shift.</p>
        </div>
        {onClear && (
          <Button
            type="button"
            variant="outline"
            onClick={onClear}
            className="border-red-200 dark:border-red-950/30 bg-red-50 dark:bg-red-950/10 text-red-600 dark:text-red-400 hover:text-white hover:bg-red-600 dark:hover:bg-red-900/40 h-9 px-4 text-xs font-semibold rounded-xl transition-colors shrink-0"
          >
            Clear
          </Button>
        )}
      </div>

      <div className="pt-2">
        <RouteSelectionSection
          routes={routes}
          buses={buses}
          selectedRouteId={formData.routeId || ''}
          selectedBusId={formData.busId || ''}
          selected_stop_name={formData.stop_name || ''}
          selectedShift={formData.shift}
          onReferenceChange={handleRefChange}
          onCapacityCheckResult={setCapacityCheckResult}
          isReadOnly={applicationState === 'submitted'}
          hideCapacityAlerts={true}
          shiftContent={
            <div className="space-y-1">
              <Label htmlFor="shift" className="block text-[11px] font-bold tracking-wider text-slate-600 dark:text-slate-500 uppercase mb-2">
                Shift Selection <span className="text-red-500">*</span>
              </Label>
              <Select
                value={formData.shift}
                onValueChange={(value) => {
                  handleInputChange('shift', value);
                  handleInputChange('routeId', '');
                  handleInputChange('busId', '');
                  handleInputChange('stop_name', '');
                  handleInputChange('busAssigned', '');
                }}
              >
                <SelectTrigger className="h-10 bg-white dark:bg-transparent border-slate-200 dark:border-slate-800 focus:border-rose-500 dark:focus:border-blue-500 focus:ring-1 focus:ring-rose-500 dark:focus:ring-blue-500 transition-colors text-xs text-slate-900 dark:text-slate-200">
                  <SelectValue placeholder="Select Shift" />
                </SelectTrigger>
                <SelectContent className="bg-white dark:bg-[#0c0e1a] border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white">
                  <SelectItem value="Morning">Morning Shift</SelectItem>
                  <SelectItem value="Evening">Evening Shift</SelectItem>
                </SelectContent>
              </Select>
            </div>
          }
        />
      </div>

      <div className="mt-auto pt-6 border-t border-slate-200 dark:border-slate-800 flex justify-between gap-4">
        <Button 
          onClick={onPrev} 
          variant="outline" 
          className="border-slate-200 dark:border-slate-800 bg-white dark:bg-transparent hover:bg-slate-50 dark:hover:bg-slate-900 text-slate-700 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white h-11 px-5 font-semibold rounded-xl transition-colors flex items-center gap-2"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Button>
        <Button 
          onClick={onNext} 
          className="bg-rose-600 hover:bg-rose-700 dark:bg-blue-600 dark:hover:bg-blue-500 text-white font-semibold h-11 px-6 rounded-xl transition-colors flex items-center gap-2"
        >
          Continue
          <ArrowRight className="w-4 h-4" />
        </Button>
      </div>
    </div>
  );
}
