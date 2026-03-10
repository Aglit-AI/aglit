type CollectPeople = () => Promise<unknown>;
type NormalizePeopleResult = (raw: unknown) => unknown;

export const runListFriendsAction = async (
  collectPeople: CollectPeople,
  normalizePeopleResult: NormalizePeopleResult
) => normalizePeopleResult(await collectPeople());
