import { fireEvent, render, screen } from "@testing-library/react";

import { navigateEmployeeChatLink } from "../../employeeChatLinkNavigation";
import { MessageOriginLink } from "./MessageOriginLink";

jest.mock("../../employeeChatLinkNavigation", () => ({
  navigateEmployeeChatLink: jest.fn(),
}));

it("opens the sending chat when the source header is clicked and stops card propagation", () => {
  const cardClick = jest.fn();
  render(
    <div onClick={cardClick}>
      <MessageOriginLink
        message={{
          metadata: {
            author: {
              kind: "agent",
              id: "agle",
              displayName: "Agle",
              origin: {
                kind: "task",
                title: "Review historical branches and deliveries",
                ticketId: "AGLI-2657",
                taskId: "source-task",
                agentId: "agle",
                sessionId: "source-chat",
                deviceId: "source-device",
              },
            },
          },
        }}
      />
    </div>,
  );
  const link = screen.getByRole("link", { name: "Sent by Agle (AGLI-2657)" });
  fireEvent.click(link);
  expect(navigateEmployeeChatLink).toHaveBeenCalledWith(
    "/employees/source-device/chats/source-chat",
    expect.anything(),
  );
  expect(cardClick).not.toHaveBeenCalled();
});
