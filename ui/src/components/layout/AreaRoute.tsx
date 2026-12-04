import { useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { routeTransition, transitionMotion, type TransitionKind } from "../../lib/areaTransition";

export default function AreaRoute({ children }: { children: ReactNode }) {
  const location = useLocation();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)", false);
  const [seen, setSeen] = useState(location);
  const [kind, setKind] = useState<TransitionKind>("none");

  if (seen !== location) {
    setSeen(location);
    setKind(routeTransition(seen, location));
  }

  return (
    <div
      className="kin-route flex min-h-0 min-w-0 flex-1 flex-col empty:hidden"
      data-motion={transitionMotion(kind, reducedMotion)}
    >
      {children}
    </div>
  );
}
