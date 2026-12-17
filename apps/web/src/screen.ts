import { useSyncExternalStore } from 'react';

// A phone-sized screen (under 768px wide), live as the window changes.
const PHONE = typeof matchMedia === 'function' ? matchMedia('(max-width: 767px)') : null;
export const isPhone = () => !!PHONE?.matches;
const onPhoneChange = (f: () => void) => { PHONE?.addEventListener('change', f); return () => PHONE?.removeEventListener('change', f); };
export const usePhone = () => useSyncExternalStore(onPhoneChange, isPhone);
