import { cn } from 'cn'

export function LoadingBar({ label, className, value }: { label: string; className?: string; value?: number }) {
  return (
    <div
      role={value === undefined ? 'status' : 'progressbar'}
      aria-valuenow={value === undefined ? undefined : Math.round(value * 100)}
      aria-label={label}
      className={cn('h-0.5 overflow-hidden bg-primary/15 pointer-events-none', className)}
    >
      {value === undefined ? (
        <div className="h-full w-1/3 bg-primary animate-loading motion-reduce:animate-none motion-reduce:w-full" />
      ) : (
        <div className="h-full bg-primary" style={{ width: value * 100 + '%' }} />
      )}
    </div>
  )
}
