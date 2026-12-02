import { useEffect, useRef, useState } from 'react';
import type { Floor, Screen, ScreenPairPreview } from '@medtablo/shared';
import { pairScreen, previewPair } from '../../api/screens.js';
import { t } from '../../i18n/uk.js';
import { isCode, nameError, normalizeCode, apiFailure } from './pairErrors.js';

export type Step = 'code' | 'details';

/**
 * State machine of the connect dialog: code -> preview -> name + floor -> pair.
 * `floors` is undefined until they are loaded: step 2 cannot be confirmed before that, otherwise
 * the screen would silently be connected to "all floors".
 */
export function usePairFlow(floors: Floor[] | undefined, onPaired: (s: Screen) => void) {
  const [step, setStep] = useState<Step>('code');
  const [codeInput, setCodeInput] = useState('');
  const [codeError, setCodeError] = useState<string | undefined>();
  const [preview, setPreview] = useState<ScreenPairPreview | null>(null);
  const [name, setName] = useState('');
  const [floorId, setFloorIdState] = useState('');
  const floorTouched = useRef(false);
  const floorsReady = floors !== undefined;
  const setFloorId = (id: string) => {
    floorTouched.current = true;
    setFloorIdState(id);
  };
  // The first floor is the default, but only once the floors are there and the user has not chosen.
  useEffect(() => {
    if (floors && !floorTouched.current) setFloorIdState(floors[0]?.id ?? '');
  }, [floors]);
  const [nameErr, setNameErr] = useState<string | undefined>();
  const [floorErr, setFloorErr] = useState<string | undefined>();
  const [general, setGeneral] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const code = useRef('');

  const backToCode = (message?: string) => {
    setPreview(null);
    setStep('code');
    setCodeError(message);
  };

  async function submitCode() {
    if (busy) return;
    const value = normalizeCode(codeInput);
    if (!isCode(value)) return setCodeError(t('screens.pair.codeFormat'));
    setBusy(true);
    setCodeError(undefined);
    try {
      setPreview(await previewPair(value));
      code.current = value;
      setStep('details');
    } catch (e) {
      setCodeError(apiFailure(e).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitDetails() {
    if (busy || !floorsReady) return;
    const problem = nameError(name);
    setNameErr(problem);
    setFloorErr(undefined);
    setGeneral(null);
    if (problem) return;
    setBusy(true);
    try {
      onPaired(await pairScreen({ code: code.current, name, floorId: floorId || null }));
    } catch (e) {
      const f = apiFailure(e);
      if (f.kind === 'code') backToCode(f.message);
      else if (f.kind === 'floor') setFloorErr(f.message);
      else setGeneral(f.message);
      setBusy(false);
    }
  }

  return {
    step,
    codeInput,
    setCodeInput,
    codeError,
    preview,
    name,
    setName,
    floorId,
    setFloorId,
    floorsReady,
    nameErr,
    floorErr,
    general,
    busy,
    submitCode,
    submitDetails,
    back: () => backToCode(),
  };
}
