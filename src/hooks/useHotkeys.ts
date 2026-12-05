import { useEffect } from 'react';
import { HOTKEY_TO_TAB } from '../lib/workspace';
import { useStudioStore } from '../store/useStudioStore';

function isInputElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

export function useHotkeys() {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if user is typing into any input/textarea/select
      if (isInputElement(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      const { setActiveTab, toggleInspector } = useStudioStore.getState();

      const targetTab = HOTKEY_TO_TAB[e.key];
      if (targetTab) {
        e.preventDefault();
        setActiveTab(targetTab);
      } else if (e.key === ']') {
        e.preventDefault();
        toggleInspector();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
