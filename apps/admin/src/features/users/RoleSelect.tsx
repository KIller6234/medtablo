import { roleSchema, type Role } from '@medtablo/shared';
import { t } from '../../i18n/uk.js';

export function RoleSelect({
  value,
  onValue,
  ...rest
}: {
  value: Role;
  onValue: (role: Role) => void;
  id?: string;
  'aria-label'?: string;
}) {
  return (
    <select {...rest} value={value} onChange={(e) => onValue(roleSchema.parse(e.target.value))}>
      {roleSchema.options.map((role) => (
        <option key={role} value={role}>
          {t(`roles.${role}`)}
        </option>
      ))}
    </select>
  );
}
