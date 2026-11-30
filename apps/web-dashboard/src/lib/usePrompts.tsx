import { useCallback, useState } from 'react';
import PromptDialog from '../components/PromptDialog';
import AlertDialog from '../components/AlertDialog';

interface PromptRequest {
  title: string;
  defaultValue: string;
  resolve: (value: string | null) => void;
}

interface AlertRequest {
  title: string;
  message: string;
  resolve: () => void;
}

/**
 * AUD-C1-044: promise-based replacements for window.prompt / window.alert.
 *
 * Usage:
 *   const { prompt, alert, dialogs } = usePrompts();
 *   const courier = await prompt(t('orders.courierPrompt'), 'tcs'); // string | null
 *   await alert(title, message);
 *   ...
 *   return <div>…{dialogs}</div>;
 *
 * The rendered dialogs share PromptDialog/AlertDialog a11y (focus trap,
 * Escape, restore) and the dashboard's i18n/theme. Sequential prompts work
 * naturally because each call awaits the previous dialog's resolution.
 */
export function usePrompts() {
  const [promptReq, setPromptReq] = useState<PromptRequest | null>(null);
  const [alertReq, setAlertReq] = useState<AlertRequest | null>(null);

  const prompt = useCallback((title: string, defaultValue = '') => {
    return new Promise<string | null>((resolve) => setPromptReq({ title, defaultValue, resolve }));
  }, []);

  const alert = useCallback((title: string, message: string) => {
    return new Promise<void>((resolve) => setAlertReq({ title, message, resolve }));
  }, []);

  const dialogs = (
    <>
      {promptReq && (
        <PromptDialog
          title={promptReq.title}
          defaultValue={promptReq.defaultValue}
          onSubmit={(value) => {
            const resolve = promptReq.resolve;
            setPromptReq(null);
            resolve(value);
          }}
          onCancel={() => {
            const resolve = promptReq.resolve;
            setPromptReq(null);
            resolve(null);
          }}
        />
      )}
      {alertReq && (
        <AlertDialog
          title={alertReq.title}
          message={alertReq.message}
          onClose={() => {
            const resolve = alertReq.resolve;
            setAlertReq(null);
            resolve();
          }}
        />
      )}
    </>
  );

  return { prompt, alert, dialogs };
}
