import { useWorkspaceFeatures } from '@/lib/workspaceFeatures';
import { orderStage, orderSteps, shippedShare } from '../orderStage';

// Where an order is, created → paid, as five segments (../orderStage.js). The
// shipping segment fills by how much has gone out, so a part shipment looks
// like one. Green once the order is paid.
// `labels`: 'current' names the step reached (a list row); 'all' names every
// step (the order panel).
export default function OrderProgress({ po, labels = 'current' }) {
  const { acknowledgement } = useWorkspaceFeatures();
  const ORDER_STEPS = orderSteps({ acknowledgement });
  const stage = orderStage(po, { acknowledgement });
  const finished = stage.step === ORDER_STEPS.length - 1;
  // A started step is never drawn empty, nor an unfinished one full.
  const width = (i) => {
    if (i > stage.step) return 0;
    if (i < stage.step || !stage.partial) return 100;
    return Math.round(Math.min(0.9, Math.max(0.15, shippedShare(po))) * 100);
  };
  const segment = (i, className = '') => (
    <span aria-hidden="true" className={`block h-1 overflow-hidden rounded-full bg-border ${className}`}>
      <span className={`block h-full rounded-full ${finished ? 'bg-success' : 'bg-accent-solid'}`} style={{ width: `${width(i)}%` }} />
    </span>
  );

  if (labels === 'all') {
    return (
      <>
        <ol aria-label="Order progress" className="grid grid-cols-5 gap-2">
          {ORDER_STEPS.map((step, i) => (
            <li
              key={step.key}
              aria-current={i === stage.step ? 'step' : undefined}
              className={`min-w-0 text-center text-[11px] tracking-tight sm:text-[13px] sm:tracking-normal ${i === stage.step ? 'font-semibold text-accent-text' : i < stage.step ? 'text-fg' : 'text-fg-muted'}`}
            >
              {segment(i, 'mb-2 h-[5px]!')}
              {step.short || step.label}
            </li>
          ))}
        </ol>
        {stage.detail && <p className="mt-2 text-xs font-medium text-fg">{stage.detail}</p>}
      </>
    );
  }
  return (
    <span className="block w-32">
      <span className="mb-1 grid grid-cols-5 gap-0.5">
        {ORDER_STEPS.map((step, i) => <span key={step.key}>{segment(i)}</span>)}
      </span>
      <span className="block text-xs leading-4 text-fg-muted">{stage.detail || ORDER_STEPS[stage.step].label}</span>
    </span>
  );
}
