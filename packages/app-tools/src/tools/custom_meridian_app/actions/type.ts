type TypeResult = {
  typed?: string;
  error?: string;
};

type TypeActionArgs<Input> = {
  input: Input;
  typeText: (input: Input) => Promise<TypeResult>;
};

export const runTypeAction = async <Input>({
  input,
  typeText,
}: TypeActionArgs<Input>): Promise<Record<string, unknown>> => {
  const typeResult = await typeText(input);
  return {
    success: !typeResult.error,
    typedText: typeResult.typed,
    error: typeResult.error,
  };
};
