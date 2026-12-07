import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import styles from './Editor.module.css';

export interface TabItem<Id extends string> {
  id: Id;
  label: string;
}

interface Props<Id extends string> {
  label: string;
  tabs: readonly TabItem<Id>[];
  selected: Id;
  /** Called to move the selection (the parent may first ask about unsaved changes). */
  onSelect: (id: Id) => void;
  idPrefix: string;
  children: ReactNode;
}

/**
 * ARIA tabs with manual activation: Left/Right/Home/End move the focus (roving tabindex),
 * Enter or Space selects. Manual, because selecting can ask "discard unsaved changes?".
 */
export function EditorTabs<Id extends string>({
  label,
  tabs,
  selected,
  onSelect,
  idPrefix,
  children,
}: Props<Id>) {
  const refs = useRef(new Map<Id, HTMLButtonElement>());

  function onKeyDown(e: KeyboardEvent) {
    const index = tabs.findIndex(
      (tab) => tab.id === document.activeElement?.getAttribute('data-tab'),
    );
    if (index < 0) return;
    let next: number;
    if (e.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    else return;
    e.preventDefault();
    refs.current.get(tabs[next]!.id)?.focus();
  }

  return (
    <>
      <div role="tablist" aria-label={label} className={styles.tabs} onKeyDown={onKeyDown}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab.id}`}
            data-tab={tab.id}
            aria-selected={tab.id === selected}
            aria-controls={tab.id === selected ? `${idPrefix}-panel` : undefined}
            tabIndex={tab.id === selected ? 0 : -1}
            className={styles.tab}
            ref={(el) => {
              if (el) refs.current.set(tab.id, el);
              else refs.current.delete(tab.id);
            }}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${idPrefix}-panel`}
        aria-labelledby={`${idPrefix}-tab-${selected}`}
        tabIndex={-1}
        className={styles.panel}
      >
        {children}
      </div>
    </>
  );
}
