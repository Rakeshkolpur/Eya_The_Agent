import React from 'react';
import { ACCESS_AREAS, ACCESS_TEXT } from '../../shared/access';
import type { AccessAllow } from '../../shared/access';
import { SettingRow, Toggle } from './widgets';

/** One switch for each thing Eya may do: the same list on the first-start screen and in Settings → Permissions. */
export function AccessSwitches({ allow, onChange }: { allow: AccessAllow; onChange: (allow: AccessAllow) => void }): React.ReactElement {
  return (
    <>
      {ACCESS_AREAS.map((area) => (
        <SettingRow key={area} name={ACCESS_TEXT[area].name} desc={ACCESS_TEXT[area].what}>
          <Toggle on={allow[area]} label={ACCESS_TEXT[area].name} onChange={(on) => onChange({ ...allow, [area]: on })} />
        </SettingRow>
      ))}
    </>
  );
}
