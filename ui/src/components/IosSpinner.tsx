
const SPOKES = 12;
const LEAD_OPACITY = 1;
const TAIL_OPACITY = 0.15;

export default function IosSpinner({
  size = 28,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  const spokeWidth = Math.max(2, size * 0.08);
  const spokeHeight = size * 0.25;
  const radius = size * 0.32;

  return (
    <span
      aria-hidden="true"
      className={`kin-ios-spinner relative inline-block flex-none text-kin-muted ${className}`}
      style={{ width: size, height: size }}
    >
      {Array.from({ length: SPOKES }, (_, index) => (
        <span
          key={index}
          className="absolute left-1/2 top-1/2 rounded-full bg-current"
          style={{
            width: spokeWidth,
            height: spokeHeight,
            opacity: LEAD_OPACITY - ((LEAD_OPACITY - TAIL_OPACITY) * index) / (SPOKES - 1),
            transform: `translate(-50%, -50%) rotate(${index * (360 / SPOKES)}deg) translateY(${-radius}px)`,
          }}
        />
      ))}
    </span>
  );
}
