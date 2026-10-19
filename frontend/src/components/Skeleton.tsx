function Bar({ className = "" }: { className?: string }) {
  return <span className={`inline-block animate-pulse rounded bg-line/70 ${className}`} aria-hidden />;
}

/** Loading placeholder shaped like the dashboard's deal rows, so the layout doesn't jump once data arrives. */
export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <ul className="divide-y divide-line" aria-busy="true" aria-label="Loading deals">
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} className="grid items-center gap-x-4 gap-y-2 py-4 sm:grid-cols-[7rem_1fr_9rem_9rem_8rem]">
          <Bar className="h-4 w-20" />
          <Bar className="h-4 w-40" />
          <Bar className="h-4 w-24 sm:ml-auto" />
          <Bar className="h-4 w-28" />
          <Bar className="h-6 w-16 sm:ml-auto" />
        </li>
      ))}
    </ul>
  );
}
