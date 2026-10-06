import { fireEvent, render, screen } from '@testing-library/react';

import { UserActionChatDialogArea, UserActionChatDialogCard } from './UserActionChatDialogCard';

describe('UserActionChatDialogArea', () => {
  it('shows only approval when both approval and task admission need attention', () => {
    const reviewApproval = jest.fn();
    const reviewTask = jest.fn();
    const taskAction = <UserActionChatDialogCard title="Task paused" onReview={reviewTask} />;
    const view = render(
      <UserActionChatDialogArea
        approval={{ title: 'Tool approval pending', onReview: reviewApproval }}
        taskAction={taskAction}
      />
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Review' })).toHaveLength(1);
    expect(screen.queryByText('Task paused')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(reviewApproval).toHaveBeenCalledTimes(1);
    expect(reviewTask).not.toHaveBeenCalled();
    view.rerender(<UserActionChatDialogArea approval={null} taskAction={taskAction} />);
    expect(screen.queryByText('Tool approval pending')).not.toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(reviewTask).toHaveBeenCalledTimes(1);
  });
  it('renders nothing when no action needs review', () => {
    render(<UserActionChatDialogArea />);
    expect(screen.queryByTestId('user-action-chat-area')).not.toBeInTheDocument();
  });
  it('preserves custom review labels and description', () => {
    const onReview = jest.fn();
    render(
      <UserActionChatDialogCard
        title="Waiting for the device"
        description="Starts when ready."
        reviewLabel="Review request"
        onReview={onReview}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for the device');
    expect(screen.getByText('Starts when ready.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review request' }));
    expect(onReview).toHaveBeenCalledTimes(1);
  });
});
