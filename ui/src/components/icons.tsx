/** Lightweight stroke icons matching the design mockups (24 viewBox). */

import type { ReactNode } from "react";

export type IconProps = {
  className?: string;
  size?: number;
  strokeWidth?: number;
};

function icon(paths: ReactNode, defaultStroke = 1.7) {
  return function StrokeIcon({ className, size = 16, strokeWidth = defaultStroke }: IconProps) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden
      >
        {paths}
      </svg>
    );
  };
}

export const IconPlus = icon(<path d="M12 5v14M5 12h14" />);
export const IconInbox = icon(
  <>
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </>,
);
export const IconSessions = icon(
  <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.2-.6L3 21l1.7-4.6A8.4 8.4 0 0 1 12 3.1a8.4 8.4 0 0 1 9 8.4Z" />,
);
export const IconAgents = icon(
  <>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
  </>,
);
export const IconRoutines = icon(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3.5 2M16.5 4.5 18 3m1 5 1.5-.5" />
  </>,
);
export const IconSettings = icon(
  <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />,
);
export const IconSearch = icon(
  <>
    <circle cx="11" cy="11" r="7" />
    <path d="m21 21-4.3-4.3" />
  </>,
);
export const IconPanel = icon(
  <>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M15 3v18" />
  </>,
);
export const IconCheck = icon(<path d="M20 6 9 17l-5-5" />);
export const IconCopy = icon(
  <>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
  </>,
);
export const IconShare = icon(
  <>
    <circle cx="18" cy="5" r="2.5" />
    <circle cx="6" cy="12" r="2.5" />
    <circle cx="18" cy="19" r="2.5" />
    <path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5" />
  </>,
);
export const IconDownload = icon(
  <>
    <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
  </>,
);
export const IconAlert = icon(
  <path d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />,
);
export const IconTerminal = icon(<path d="M4 17l6-6-6-6M12 19h8" />);
export const IconSend = icon(<path d="M12 19V5M5 12l7-7 7 7" />);
export const IconStop = icon(
  <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />,
);
export const IconBack = icon(<path d="M15 18l-6-6 6-6" />);
export const IconFile = icon(
  <>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <path d="M14 2v6h6" />
  </>,
);
export const IconFolder = icon(
  <>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5zM3 9h18" />
  </>,
);
export const IconFolderOpen = icon(
  <>
    <path d="M5 5h3.9a2 2 0 0 1 1.7.9l.8 1.2a2 2 0 0 0 1.7.9H18a2 2 0 0 1 2 2v1" />
    <path d="M3.5 10H20a2 2 0 0 1 1.9 2.6l-1.4 5A2 2 0 0 1 18.6 19H4.7a2 2 0 0 1-2-2.2L3.5 10z" />
  </>,
);
export const IconMachine = icon(
  <>
    <rect x="3" y="4.5" width="18" height="12" rx="2" />
    <path d="M9 20h6M12 16.5V20" />
  </>,
);
export const IconChevron = icon(<path d="M9 18l6-6-6-6" />);
export const IconChevronDown = icon(<path d="M6 9l6 6 6-6" />);
/** The overflow affordance: actions that belong to the page, not the screen. */
export const IconMore = icon(
  <>
    <circle cx="5" cy="12" r="1.2" fill="currentColor" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" />
    <circle cx="19" cy="12" r="1.2" fill="currentColor" />
  </>,
);
export const IconImage = icon(
  <>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <circle cx="9" cy="9" r="1.6" />
    <path d="M21 15l-5-5L5 21" />
  </>,
);
export const IconX = icon(<path d="M18 6 6 18M6 6l12 12" />);
export const IconTrash = icon(
  <path d="M3 6h18M8 6V4h8v2m3 0-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 5v6m4-6v6" />,
);
export const IconKin = icon(
  <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" />,
  1.6,
);
/** The compose mark: a pencil over a line, the phone's "start something". */
export const IconPencil = icon(
  <>
    <path d="M12 20h9" />
    <path d="M16.4 3.6a2.1 2.1 0 0 1 3 3L7.4 18.6a2 2 0 0 1-.9.5l-2.8.8a.5.5 0 0 1-.6-.6l.8-2.8a2 2 0 0 1 .5-.9z" />
  </>,
);
export const IconPin = icon(<path d="M12 17v5M9 3h6l-1 7h3l-5 5-5-5h3L9 3z" />);
export const IconFilter = icon(<path d="M4 5h16l-6 7.2V18l-4 2v-7.8L4 5Z" />);
export const IconExternal = icon(
  <path d="M14 4h6v6M10 14 20 4m0 10v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5" />,
);
export const IconPullRequest = icon(
  <>
    <circle cx="6" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M6 9v6M15 6h1a3 3 0 0 1 3 3v3m-3 3 3-3 3 3" />
  </>,
);
export const IconRefresh = icon(
  <>
    <path d="M23 4v6h-6" />
    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
  </>,
);
export const IconArchive = icon(
  <path d="M3 7h18v2H3zm2 2v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9m-9 4h4" />,
);
/** Out of the archive: the circular arrow that means "put it back". */
export const IconRestore = icon(
  <>
    <path d="M3 12a9 9 0 1 0 3-6.7" />
    <path d="M3 4v5h5" />
  </>,
);

const IconSpinnerBase = icon(<path d="M21 12a9 9 0 1 1-6.219-8.56" />, 2);

/** Animated spinning loader icon. */
export function IconSpinner({ className = "", ...props }: IconProps) {
  return <IconSpinnerBase {...props} className={`animate-spin ${className}`} />;
}
