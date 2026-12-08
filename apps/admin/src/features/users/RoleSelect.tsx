import { assignableRoleSchema, type AssignableRole } from '@medtablo/shared';
import { t } from '../../i18n/uk.js';

export function RoleSelect({
  value,
  onValue,
  ...rest
}: {
  value: AssignableRole;
  onValue: (role: AssignableRole) => void;
  id?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
}) {
  return (
    <select
      {...rest}
      value={value}
      onChange={(e) => onValue(assignableRoleSchema.parse(e.target.value))}
    >
      {assignableRoleSchema.options.map((role) => (
        <option key={role} value={role}>
          {t(`roles.${role}`)}
        </option>
      ))}
    </select>
  );
}
