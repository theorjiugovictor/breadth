import { useEffect, useRef, useState } from "react";
import { Bot, ChevronLeft, ChevronRight, CirclePlay, Clock, Inbox, MousePointerClick, Pause, Play, RotateCcw, Route, Terminal, X, type LucideIcon } from "lucide-react";
import type { Journey } from "@breadth/insights";

/** "sometimes" and "later" are what a list of steps cannot show by itself. */
function When({ step }: { step: Journey["steps"][number] }) {
  const when = [step.sometimes && "sometimes", step.later && "later"].filter(Boolean).join(", ");
  return when ? <span className="journey-when">{when}</span> : null;
}

/** What sets a journey off, at a glance. */
const START: Record<Journey["kind"], LucideIcon> = { request: Route, message: Inbox, command: Terminal, job: Clock, tool: Bot, action: MousePointerClick, function: CirclePlay };
const FEW = 8;

export function JourneyList({ journeys, active, stepIdx, onOpen, onStep }: { journeys: Journey[]; active?: string; stepIdx: number; onOpen: (id: string | undefined) => void; onStep: (i: number) => void }) {
  const [all, setAll] = useState(false);
  if (!journeys.length) return null;
  const shown = all ? journeys : journeys.filter((j, i) => i < FEW || j.id === active);
  return (
    <div className="group journeys">
      <div className="section-title">What this system does</div>
      {shown.map((j) => {
        const on = j.id === active;
        const Icon = START[j.kind];
        return (
          <div key={j.id} className={`journey${on ? " on" : ""}`}>
            <button className="journey-head" onClick={() => onOpen(on ? undefined : j.id)} aria-expanded={on}>
              <Icon size={15} />
              <span className="journey-title">
                {j.title}
                <small>{j.entry}</small>
              </span>
              <span className="count">{j.steps.length} steps</span>
            </button>
            {on && (
              <ol>
                {j.steps.map((s, i) => (
                  <li key={i}>
                    <button className={i === stepIdx ? "now" : i < stepIdx ? "done" : ""} aria-current={i === stepIdx ? "step" : undefined} onClick={() => onStep(i)}>
                      <span className="n">{i + 1}</span>
                      <span>
                        {s.text} <When step={s} />
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        );
      })}
      {journeys.length > FEW && (
        <button className="journey-more" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? "Show fewer" : `Show all ${journeys.length}`}
        </button>
      )}
    </div>
  );
}

export function JourneyPlayer({ journey, stepIdx, playing, onStep, onPlay, onClose }: { journey: Journey; stepIdx: number; playing: boolean; onStep: (i: number) => void; onPlay: (p: boolean) => void; onClose: () => void }) {
  const last = journey.steps.length - 1;
  const step = journey.steps[stepIdx];
  const atEnd = stepIdx >= last;
  const play = useRef<HTMLButtonElement>(null);
  useEffect(() => play.current?.focus({ preventScroll: true }), [journey.id]);
  return (
    <div className="player journey-player" role="toolbar" aria-label="Journey player">
      <button className="icon-btn" onClick={() => onStep(Math.max(0, stepIdx - 1))} disabled={stepIdx === 0} aria-label="Previous step">
        <ChevronLeft size={17} />
      </button>
      <button
        ref={play}
        className="icon-btn play"
        onClick={() => {
          if (atEnd) onStep(0);
          onPlay(atEnd || !playing);
        }}
        aria-label={playing ? "Pause" : atEnd ? "Play again" : "Play"}
      >
        {playing ? <Pause size={16} /> : atEnd ? <RotateCcw size={16} /> : <Play size={16} />}
      </button>
      <button className="icon-btn" onClick={() => onStep(Math.min(last, stepIdx + 1))} disabled={atEnd} aria-label="Next step">
        <ChevronRight size={17} />
      </button>
      <span className="journey-now" aria-live="polite">
        <small>
          {journey.title} · {stepIdx + 1} of {journey.steps.length}
        </small>
        <span>
          {step?.text} {step && <When step={step} />}
        </span>
      </span>
      <button className="icon-btn" onClick={onClose} aria-label="Close the journey">
        <X size={16} />
      </button>
    </div>
  );
}
