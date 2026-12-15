import { Clock } from "lucide-react";

export function ComingSoonPanel({
  title,
  phase,
  description,
  plannedCapabilities,
}: {
  title: string;
  phase: string;
  description: string;
  plannedCapabilities: string[];
}) {
  return (
    <div className="mx-auto max-w-2xl rounded-xl border border-border bg-card p-6 sm:p-8">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-soft text-primary">
          <Clock className="h-5 w-5" />
        </div>
        <div>
          <span className="inline-block rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-semibold text-foreground">
            Coming Soon — {phase}
          </span>
          <h2 className="mt-1 text-xl font-semibold text-foreground">{title}</h2>
        </div>
      </div>

      <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>

      <div className="mt-6 rounded-lg border border-border bg-card-2 p-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Planned in {phase}
        </h3>
        <ul className="mt-2.5 space-y-1.5 text-sm text-foreground">
          {plannedCapabilities.map((item) => (
            <li key={item} className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
