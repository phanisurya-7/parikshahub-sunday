import { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

export function PortalEmblemIcon({ className = 'icon-md', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <path d="M3 21h18M5 21V10l7-6 7 6v11" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 21v-6h6v6M10 10h4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function MenuIcon({ className = 'icon-md', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className={className} aria-hidden="true" {...props}>
      <path d="M4 6h16M4 12h16M4 18h16" strokeLinecap="round" />
    </svg>
  );
}

export function CloseIcon({ className = 'icon-md', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className={className} aria-hidden="true" {...props}>
      <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
    </svg>
  );
}

export function DashboardIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <rect x="3" y="3" width="7" height="9" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5" rx="1.5" />
    </svg>
  );
}

export function ClipboardCheckIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2" strokeLinecap="round" />
      <rect x="9" y="3" width="6" height="4" rx="1" />
      <path d="M9 14l2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function DocumentIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" strokeLinejoin="round" />
      <path d="M14 3v5h5M9 13h6M9 17h4" strokeLinecap="round" />
    </svg>
  );
}

export function CreditCardIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M2 10h20M6 15h4" strokeLinecap="round" />
    </svg>
  );
}

export function UserIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <circle cx="12" cy="8" r="4" />
      <path d="M5 20a7 7 0 0114 0" strokeLinecap="round" />
    </svg>
  );
}

export function HelpCircleIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 014.3 1.7c0 1.6-2.3 2-2.3 3.3M12 17.5h.01" strokeLinecap="round" />
    </svg>
  );
}

export function LogOutIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ShieldCheckIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z" strokeLinejoin="round" />
      <path d="M9 12l2 2 4-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function EyeIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" strokeLinejoin="round" />
      <circle cx="12" cy="12" r="2.8" />
    </svg>
  );
}

export function EyeOffIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <path d="M3 3l18 18M10.6 10.6a2.5 2.5 0 003.5 3.5" strokeLinecap="round" />
      <path d="M9.9 5.2A10.7 10.7 0 0112 5c6.5 0 10 7 10 7a17.2 17.2 0 01-4.1 4.8M6.5 6.8C3.8 8.7 2 12 2 12s3.5 7 10 7c1.6 0 3-.3 4.3-.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IdCardIcon({ className = 'icon-sm', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true" {...props}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="8.5" cy="11" r="2" />
      <path d="M5.8 15.5c.7-1.3 1.7-2 2.7-2s2 .7 2.7 2" strokeLinecap="round" />
      <path d="M14 10h4.5M14 14h4.5" strokeLinecap="round" />
    </svg>
  );
}

export function GovBuildingIllustration({ className = 'hero-illustration', ...props }: IconProps) {
  return (
    <svg viewBox="0 0 360 250" fill="none" className={className} aria-hidden="true" {...props}>
      <rect x="16" y="210" width="328" height="16" rx="4" fill="#12315B" />
      <rect x="34" y="196" width="292" height="14" rx="2" fill="#2457A7" />
      <rect x="52" y="96" width="256" height="100" fill="#FFFFFF" stroke="#DCE3EC" strokeWidth="2" />
      <path d="M40 96L180 34L320 96H40Z" fill="#12315B" />
      <path d="M56 92L180 42L304 92H56Z" fill="#2457A7" />
      <rect x="168" y="20" width="24" height="14" rx="3" fill="#F28C28" />
      <circle cx="180" cy="68" r="14" fill="#FFFFFF" />
      <circle cx="180" cy="68" r="8" fill="#F28C28" />
      <rect x="70" y="110" width="18" height="86" rx="2" fill="#E8EEF6" stroke="#CBD5E1" />
      <rect x="114" y="110" width="18" height="86" rx="2" fill="#E8EEF6" stroke="#CBD5E1" />
      <rect x="228" y="110" width="18" height="86" rx="2" fill="#E8EEF6" stroke="#CBD5E1" />
      <rect x="272" y="110" width="18" height="86" rx="2" fill="#E8EEF6" stroke="#CBD5E1" />
      <rect x="156" y="128" width="48" height="68" rx="4" fill="#12315B" />
      <rect x="166" y="138" width="28" height="58" rx="2" fill="#2457A7" />
      <rect x="44" y="96" width="272" height="6" fill="#F28C28" />
    </svg>
  );
}
