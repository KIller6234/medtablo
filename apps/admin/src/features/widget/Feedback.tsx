import schedule from '../schedule/Schedule.module.css';

export type Result = { ok: boolean; text: string } | null;

/** The outcome of a write, shown next to what was written. */
export function Feedback({ result }: { result: Result }) {
  return (
    <>
      <p role="status" className={schedule.status}>
        {result?.ok ? result.text : ''}
      </p>
      {result && !result.ok ? (
        <p role="alert" className={schedule.alert}>
          {result.text}
        </p>
      ) : null}
    </>
  );
}
