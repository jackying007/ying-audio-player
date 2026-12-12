import { cn } from 'cn'

export function LoadingBar({ label, className }: { label: string; className?: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cn('h-0.5 overflow-hidden bg-primary/15 pointer-events-none', className)}
    >
      <div className="h-full w-1/3 bg-primary animate-loading motion-reduce:animate-none motion-reduce:w-full" />
    </div>
  )
}
