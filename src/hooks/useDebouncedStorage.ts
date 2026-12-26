/**
 * useDebouncedStorage - Non-blocking localStorage with debouncing
 * 
 * Prevents input lag by:
 * - Batching writes using requestIdleCallback
 * - Debouncing to reduce write frequency
 * - Never blocking the main thread
 */

"use client";

import { useCallback, useEffect, useMemo, useRef } from 'react';

interface StorageOptions {
  debounceMs?: number;
  excludeFields?: string[];
}

export function useDebouncedStorage<T extends Record<string, any>>(
  key: string,
  options: StorageOptions = {}
) {
  const { debounceMs = 500, excludeFields = [] } = options;
  
  const debounceTimer = useRef<NodeJS.Timeout | null>(null);
  const pendingData = useRef<Partial<T> | null>(null);
  const isScheduled = useRef(false);

  /**
   * Filter excluded paths and blob URLs before serializing to localStorage
   */
  const excludeFieldsRef = useRef(excludeFields);
  excludeFieldsRef.current = excludeFields;

  const filterObjectForStorage = useCallback((data: Partial<T>) => {
    const currentExcludeFields = excludeFieldsRef.current;
    const shouldExclude = (path: string, value: any): boolean => {
      if (currentExcludeFields.includes(path)) {
        return true;
      }
      if (typeof value === 'string' && value.startsWith('blob:')) {
        return true;
      }
      return false;
    };

    const filterObject = (obj: any, parentPath: string = ''): any => {
      if (obj === null || obj === undefined) return obj;

      if (Array.isArray(obj)) {
        return obj.map((item, index) => filterObject(item, `${parentPath}[${index}]`));
      }

      if (typeof obj === 'object') {
        const filtered: any = {};
        Object.keys(obj).forEach((k) => {
          const currentPath = parentPath ? `${parentPath}.${k}` : k;
          const value = obj[k];

          if (!shouldExclude(currentPath, value)) {
            filtered[k] = filterObject(value, currentPath);
          }
        });
        return filtered;
      }

      return obj;
    };

    return filterObject(data);
  }, []);

  /**
   * Flush pending data to localStorage using requestIdleCallback
   */
  const idleCallbackRef = useRef<ReturnType<typeof requestIdleCallback> | ReturnType<typeof setTimeout> | null>(null);

  const flush = () => {
    if (!pendingData.current) return;

    const dataToSave = { ...pendingData.current };
    const filteredData = filterObjectForStorage(dataToSave);

    const writeToStorage = () => {
      try {
        localStorage.setItem(key, JSON.stringify(filteredData));
        console.log(`✅ [useDebouncedStorage] Saved to localStorage key: ${key}`, Object.keys(filteredData).length, 'fields');
      } catch (error) {
        console.warn(`[useDebouncedStorage] Failed to write to localStorage:`, error);
      }
      isScheduled.current = false;
      idleCallbackRef.current = null;
    };

    // Use requestIdleCallback if available, otherwise setTimeout
    if (typeof requestIdleCallback !== 'undefined') {
      idleCallbackRef.current = requestIdleCallback(writeToStorage, { timeout: 1000 });
    } else {
      idleCallbackRef.current = setTimeout(writeToStorage, 0);
    }

    pendingData.current = null;
  };

  /**
   * Save data with debouncing
   */
  const save = (data: Partial<T>) => {
    // Update pending data
    pendingData.current = { ...pendingData.current, ...data };

    // Clear existing timer
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
    }

    // Schedule flush
    debounceTimer.current = setTimeout(() => {
      if (!isScheduled.current) {
        isScheduled.current = true;
        flush();
      }
    }, debounceMs);
  };

  /**
   * Load data from localStorage
   */
  const load = (): T | null => {
    try {
      const stored = localStorage.getItem(key);
      if (!stored) {
        console.log(`📭 [useDebouncedStorage] No data found for key: ${key}`);
        return null;
      }
      const parsed = JSON.parse(stored) as T;
      console.log(`📬 [useDebouncedStorage] Loaded from localStorage key: ${key}`, Object.keys(parsed).length, 'fields');
      return parsed;
    } catch (error) {
      console.warn(`[useDebouncedStorage] Failed to read from localStorage:`, error);
      return null;
    }
  };

  /**
   * Clear storage
   */
  const clear = useCallback(() => {
    try {
      localStorage.removeItem(key);
      pendingData.current = null;
      isScheduled.current = false;
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
      if (idleCallbackRef.current !== null) {
        if (typeof requestIdleCallback !== 'undefined' && typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
          cancelIdleCallback(idleCallbackRef.current as number);
        } else {
          clearTimeout(idleCallbackRef.current as ReturnType<typeof setTimeout>);
        }
        idleCallbackRef.current = null;
      }
    } catch (error) {
      console.warn(`[useDebouncedStorage] Failed to clear localStorage:`, error);
    }
  }, [key]);

  /**
   * Flush pending data synchronously on unmount, refresh, or tab hide
   */
  useEffect(() => {
    const flushSync = () => {
      if (!pendingData.current) return;
      const dataToSave = filterObjectForStorage({ ...pendingData.current });
      try {
        localStorage.setItem(key, JSON.stringify(dataToSave));
      } catch {
        // Storage full or unavailable - non-fatal
      }
      pendingData.current = null;
    };

    window.addEventListener('beforeunload', flushSync);
    window.addEventListener('pagehide', flushSync);

    return () => {
      window.removeEventListener('beforeunload', flushSync);
      window.removeEventListener('pagehide', flushSync);
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
      }
      if (idleCallbackRef.current !== null) {
        if (typeof requestIdleCallback !== 'undefined' && typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
          cancelIdleCallback(idleCallbackRef.current as number);
        } else {
          clearTimeout(idleCallbackRef.current as ReturnType<typeof setTimeout>);
        }
        idleCallbackRef.current = null;
      }
      flushSync();
    };
  }, [key, filterObjectForStorage]);

  const saveStable = useCallback(save, [key, debounceMs, filterObjectForStorage]);
  const loadStable = useCallback(load, [key]);

  return useMemo(() => ({ save: saveStable, load: loadStable, clear }), [saveStable, loadStable, clear]);
}
