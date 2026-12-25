import { useId } from 'react';
import { t } from '../../i18n/uk.js';
import { useAccess } from '../access/AccessProvider.js';
import ApiKeysTab from '../api-keys/ApiKeysTab.js';
import WidgetTab from '../widget/WidgetTab.js';

/** "Інтеграції": the website widget and the API keys on one page, each only with its option on. */
export default function IntegrationsTab() {
  const options = useAccess()?.options ?? null;
  const widgetId = useId();
  const apiId = useId();
  // While the options are unknown both stay: the server enforces the option anyway.
  const has = (option: string) => options === null || options.includes(option);

  return (
    <>
      {has('widget') ? (
        <section aria-labelledby={widgetId}>
          <h2 id={widgetId}>{t('tabs.widget')}</h2>
          <WidgetTab headingLevel={3} />
        </section>
      ) : null}
      {has('api') ? (
        <section aria-labelledby={apiId}>
          <h2 id={apiId}>{t('tabs.api')}</h2>
          <ApiKeysTab headingLevel={3} />
        </section>
      ) : null}
    </>
  );
}
