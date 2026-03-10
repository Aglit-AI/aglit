type CollectPeople = () => Promise<unknown>;
type NormalizePeopleResult = (raw: unknown) => unknown;

export const runSearchFriendsAction = async (
  collectPeople: CollectPeople,
  normalizePeopleResult: NormalizePeopleResult
) => normalizePeopleResult(await collectPeople());
