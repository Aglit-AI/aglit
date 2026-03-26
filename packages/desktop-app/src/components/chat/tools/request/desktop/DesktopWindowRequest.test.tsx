import { describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';

import { DesktopWindowRequest } from './index';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => {
      if (key === 'toolRequest.listOpenApps') {
        return 'Get Open Apps';
      }
      return key;
    },
  }),
}));

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: () => null,
}));

describe('DesktopWindowRequest', () => {
  it('routes list_apps to the Get Open Apps request preview', () => {
    render(
      <DesktopWindowRequest
        args={{
          action: 'list_apps',
          x_aglit_ai_tool_reason: 'Checking open apps',
        }}
      />
    );

    expect(screen.getByText('Get Open Apps')).toBeTruthy();
    expect(screen.queryByText('Windows')).toBeNull();
  });
});
