import { uk } from '../i18n.js';

/** "123456" -> "123 456": easier to read from 5 m and to type. */
export const groupCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export function PairingScreen({ code, offline }: { code: string | null; offline: boolean }) {
  return (
    <main className="pair">
      <h1>{uk.pairTitle}</h1>
      {code ? (
        <p className="pair-code" role="img" aria-label={code.split('').join(' ')}>
          <span aria-hidden="true">{groupCode(code)}</span>
        </p>
      ) : (
        <p className="pair-wait" role="status">
          {uk.loading}
        </p>
      )}
      <p className="pair-step">{uk.pairStep}</p>
      <p className="pair-state" role="status">
        {offline ? uk.offline : code ? uk.pairWait : ''}
      </p>
    </main>
  );
}
