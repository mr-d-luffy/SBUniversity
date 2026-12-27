import clsx from "clsx";
import type { HTMLAttributes } from "react";

export function Skeleton({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={clsx("animate-pulse rounded-lg bg-cream-200", className)}
      {...rest}
    />
  );
}

export function SkeletonList({
  rows = 3,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div
      className={clsx("space-y-3", className)}
      aria-busy="true"
      aria-label="Loading content"
      role="status"
    >
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="min-w-0 rounded-xl border border-cream-300 bg-white p-4 shadow-sm"
        >
          <div className="flex items-center gap-3">
            <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-2/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function PageSkeleton({
  cards = 3,
  rows = 3,
}: {
  cards?: number;
  rows?: number;
}) {
  return (
    <div className="min-w-0 space-y-5" aria-busy="true" aria-label="Loading page">
      <div className="space-y-2" aria-hidden="true">
        <Skeleton className="h-8 w-2/3 max-w-sm" />
        <Skeleton className="h-4 w-full max-w-xl" />
      </div>
      {cards > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-hidden="true">
          {Array.from({ length: cards }, (_, index) => (
            <div
              key={index}
              className="space-y-3 rounded-xl border border-cream-300 bg-white p-4 shadow-sm sm:p-5"
            >
              <Skeleton className="h-6 w-1/3" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-full" />
            </div>
          ))}
        </div>
      )}
      {rows > 0 && <SkeletonList rows={rows} />}
    </div>
  );
}
