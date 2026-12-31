import type { ExtensionReport } from '@shared/extensionHost';
import './extension-report.css';

/** Worker reports are data only; no markup, executable links or arbitrary React. */
export function ExtensionReportView({ report }: { report: ExtensionReport }) {
  const fields = Array.isArray(report.fields) ? report.fields.filter(field =>
    typeof field?.label === 'string' &&
    (field.value === null || ['string', 'number', 'boolean'].includes(typeof field.value))
  ).slice(0, 256) : [];
  return (
    <div className="fl-extension-report">
      {typeof report.summary === 'string' && report.summary && <p>{report.summary.slice(0, 8192)}</p>}
      {fields.length ? <dl>
        {fields.map((field, index) => (
          <div key={index}>
            <dt>{field.label.slice(0, 256)}</dt>
            <dd>{field.value === null ? '—' : String(field.value).slice(0, 8192)}
              {typeof field.unit === 'string' && field.unit ? ' ' + field.unit.slice(0, 48) : ''}
            </dd>
          </div>
        ))}
      </dl> : <span className="fl-extension-report-muted">无附加字段</span>}
    </div>
  );
}
