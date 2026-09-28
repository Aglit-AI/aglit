type ClickActionArgs<Input> = {
  input: Input;
  clickElement: (input: Input) => Promise<{ clicked?: unknown; error?: string }>;
};

export const runClickAction = async <Input>({
  input,
  clickElement,
}: ClickActionArgs<Input>): Promise<Record<string, unknown>> => {
  const clickResult = await clickElement(input);
  return {
    success: !clickResult.error,
    clickedElement: clickResult.clicked,
    error: clickResult.error,
  };
};
