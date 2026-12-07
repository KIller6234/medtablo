import { Component, type ReactNode } from 'react';
import { useI18n } from '../i18n.js';
import { scheduleRecovery } from './recover.js';
import { pageGuard } from './reloadGuard.js';

const defaultRecover = () =>
  scheduleRecovery({ guard: pageGuard, reload: () => window.location.reload() });

function RenderError() {
  const { t } = useI18n();
  return (
    <p className="boot" role="alert">
      {t('renderError')}
    </p>
  );
}

/**
 * Error boundary around the board and the alert screen (task 8.3): a render error shows a static
 * message (or `fallback`) and reloads the page with a backoff and a loop guard (see `recover.ts`).
 */
export class RenderGuard extends Component<
  { children: ReactNode; recover?: () => () => void; fallback?: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  private cancel: (() => void) | null = null;
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    console.error('render failed:', error instanceof Error ? error.message : 'unknown');
    this.cancel ??= (this.props.recover ?? defaultRecover)();
  }
  override componentWillUnmount() {
    this.cancel?.();
  }
  override render() {
    return this.state.failed ? (this.props.fallback ?? <RenderError />) : this.props.children;
  }
}
