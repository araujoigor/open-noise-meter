import React from 'react';

interface AppIconProps {
  className?: string;
  size?: number;
}

export const AppIcon: React.FC<AppIconProps> = ({ className = 'size-8', size }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 100 100"
      fill="none"
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="appIconBg" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#0e1322" />
          <stop offset="100%" stopColor="#070a14" />
        </linearGradient>
        <linearGradient id="appIconCenter" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="50%" stopColor="#818cf8" />
          <stop offset="100%" stopColor="#6366f1" />
        </linearGradient>
        <linearGradient id="appIconMid" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#60a5fa" />
          <stop offset="100%" stopColor="#6366f1" />
        </linearGradient>
      </defs>

      {/* Background squircle */}
      <rect width="100" height="100" rx="23" fill="url(#appIconBg)" />
      <rect x="1" y="1" width="98" height="98" rx="22" stroke="#1f2845" strokeWidth="2" />

      {/* Sound level bars in Nocturnal Indigo / Electric Sky */}
      <rect x="20" y="43" width="8" height="14" rx="4" fill="#6366f1" />
      <rect x="34" y="30" width="8" height="40" rx="4" fill="url(#appIconMid)" />
      <rect x="48" y="17" width="8" height="66" rx="4" fill="url(#appIconCenter)" />
      <rect x="62" y="34" width="8" height="32" rx="4" fill="url(#appIconMid)" />
      <circle cx="80" cy="50" r="4" fill="#38bdf8" />
    </svg>
  );
};
