/// <reference types="jest" />
import { AgentScenario } from '@aglit-ai/types';
import { fireEvent, render, screen } from '@testing-library/react';

import { ScenarioLaunchButton } from './ScenarioLaunchButton';

describe('ScenarioLaunchButton', () => {
  const scenario: AgentScenario = {
    id: 'scenario-1',
    name: 'Walkthrough',
    toolId: 'custom:demo',
    entryPoint: 'main.ts',
    isVisibleInDropdown: true,
  };

  it('runs the default action when main button is clicked', () => {
    const onLaunchDefault = jest.fn();
    render(
      <ScenarioLaunchButton
        label="Chat"
        scenarios={[scenario]}
        onLaunchDefault={onLaunchDefault}
        buttonClassName="btn"
        caretButtonClassName="btn"
      />
    );

    fireEvent.click(screen.getByText('Chat'));
    expect(onLaunchDefault).toHaveBeenCalledTimes(1);
  });

  it('runs the scenario action when selected from dropdown', () => {
    const onLaunchScenario = jest.fn();
    render(
      <ScenarioLaunchButton
        label="Chat"
        scenarios={[scenario]}
        onLaunchDefault={jest.fn()}
        onLaunchScenario={onLaunchScenario}
        buttonClassName="btn"
        caretButtonClassName="btn"
      />
    );

    fireEvent.click(screen.getByLabelText('Chat scenarios'));
    fireEvent.click(screen.getByText('Walkthrough'));

    expect(onLaunchScenario).toHaveBeenCalledWith(scenario);
  });
});
