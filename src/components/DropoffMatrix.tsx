"use client";

import { Button } from "@/components/ui/button";
import { Select,SelectContent,SelectItem,SelectTrigger,SelectValue } from "@/components/ui/select";
import { useToast } from "@/contexts/toast-context";
import { DropoffAssignment } from "@/data/notification_templates";
import { Route } from "@/lib/types";
import { Trash2 } from "lucide-react";
import { useEffect,useState } from "react";

interface DropoffMatrixProps {
  routes: Route[];
  buses: any[];
  assignments: DropoffAssignment[];
  onChange: (assignments: DropoffAssignment[]) => void;
}

export default function DropoffMatrix({ routes, buses, assignments, onChange }: DropoffMatrixProps) {
  const { addToast } = useToast();

  // Helper function to extract number from string
  const extractNumber = (str: string): string => {
    if (!str) return '0';
    const match = str.match(/\d+/);
    return match ? match[0] : '0';
  };

  const [rows, setRows] = useState<Array<{
    busId: string;
    busNumber: string;
    plateNumber?: string;
    routeId: string;
    routeName: string;
    stops: Array<{ name: string; stop_name?: string }>;
  }>>([]);

  // Initialize rows based on buses prop
  useEffect(() => {
    if (buses && buses.length > 0) {
      const initialRows = buses.map(bus => {
        const assignment = assignments?.find(a => a.busId === (bus.id || bus.busId));
        return {
          busId: bus.id || bus.busId,
          busNumber: `Bus-${extractNumber(bus.busId || bus.id)}`,
          plateNumber: bus.busNumber || '',
          routeId: assignment?.routeId || '',
          routeName: assignment?.routeName || '',
          stops: assignment?.stops || []
        };
      });
      setRows(initialRows);
    }
  }, [buses, assignments]);

  // Get all assigned route IDs for highlighting
  const routeIds = rows.filter(row => row.routeId).map(row => row.routeId);

  const handleRouteChange = (busIndex: number, routeId: string | undefined) => {
    const newRows = [...rows];

    if (routeId && routeId !== '__none__') {
      const route = routes.find(r => r.routeId === routeId);
      if (route) {
        newRows[busIndex] = {
          ...newRows[busIndex],
          routeId: route.routeId,
          routeName: route.routeName,
          stops: route.stops.map(stop => ({
            name: typeof stop === 'string' ? stop : stop.name,
            stop_name: typeof stop === 'string' ? undefined : stop.stop_name
          }))
        };
      }
    } else {
      // Clear selection
      newRows[busIndex] = {
        ...newRows[busIndex],
        routeId: '',
        routeName: '',
        stops: []
      };
    }

    setRows(newRows);
    updateAssignments(newRows);
  };

  const updateAssignments = (updatedRows: typeof rows) => {
    const validAssignments: DropoffAssignment[] = updatedRows
      .filter(row => row.routeId && row.stops.length > 0)
      .map(row => ({
        busId: row.busId,
        busNumber: row.busNumber,
        plateNumber: row.plateNumber,
        routeId: row.routeId,
        routeName: row.routeName,
        stops: row.stops
      }));

    onChange(validAssignments);
  };

  const handleClearRow = (busIndex: number) => {
    const newRows = [...rows];
    newRows[busIndex] = {
      ...newRows[busIndex],
      routeId: '',
      routeName: '',
      stops: []
    };
    setRows(newRows);
    updateAssignments(newRows);
  };

  const formatStops = (stops: Array<{ name: string }>) => {
    if (stops.length === 0) return '';
    // Show all stops
    return stops.map(s => s.name).join(', ');
  };

  // Sort routes numerically
  const sortedRoutes = [...routes].sort((a, b) => {
    const numA = parseInt(a.routeId.replace('route_', ''));
    const numB = parseInt(b.routeId.replace('route_', ''));
    return numA - numB;
  });

  return (
    <div className="space-y-2 sm:space-y-3">
      {/* Matrix Table */}
      <div className="border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full table-fixed min-w-[540px]">
            <colgroup>
              <col className="w-[26%]" />
              <col className="w-[22%]" />
              <col className="w-[40%]" />
              <col className="w-[12%]" />
            </colgroup>
            <thead className="bg-slate-50 dark:bg-gray-800 border-b border-slate-200 dark:border-slate-700">
              <tr>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Bus
                </th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Route
                </th>
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Stops
                </th>
                <th className="px-3 py-2.5 text-center text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Action
                </th>
              </tr>
            </thead>
            <tbody className="bg-white dark:bg-gray-900 divide-y divide-slate-200 dark:divide-gray-700">
              {rows.map((row, index) => (
                <tr key={row.busId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50 transition-colors">
                  <td className="px-3 py-2.5 truncate">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-1.5 min-w-0">
                      <span className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-200 shrink-0">{row.busNumber}</span>
                      {row.plateNumber && (
                        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">({row.plateNumber})</span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <Select
                      key={`${row.busId}-${row.routeId || 'empty'}`}
                      value={row.routeId || undefined}
                      onValueChange={(value) => handleRouteChange(index, value)}
                    >
                      <SelectTrigger className="w-full h-8 text-xs bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-700 rounded-md">
                        <SelectValue placeholder="Select" />
                      </SelectTrigger>
                      <SelectContent className="text-xs z-[100]">
                        <SelectItem value="__none__" className="text-xs">None</SelectItem>
                        {sortedRoutes.map(route => {
                          const isAssigned = routeIds.includes(route.routeId) && route.routeId !== row.routeId;
                          return (
                            <SelectItem
                              key={route.routeId}
                              value={route.routeId}
                              className={`text-xs ${isAssigned ? "text-blue-700 dark:text-blue-300 font-semibold bg-blue-50 dark:bg-blue-600/20" : ""}`}
                            >
                              {route.routeName} {isAssigned ? '• Assigned' : ''}
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </td>
                  <td className="px-3 py-2.5 text-xs text-slate-600 dark:text-slate-400 max-w-0">
                    {row.routeId ? (
                      <span className="block truncate" title={row.stops.map(s => s.name).join(', ')}>
                        {formatStops(row.stops)}
                      </span>
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500 italic text-xs">Unassigned</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    {row.routeId && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handleClearRow(index)}
                        title="Clear"
                        className="h-7 w-7 p-0 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-md cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4 text-slate-400 hover:text-red-500 transition-colors" />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
}

