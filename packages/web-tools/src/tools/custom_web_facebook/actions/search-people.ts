type CollectPeople = () => Promise<unknown>;

export const runSearchPeopleAction = async (collectPeople: CollectPeople) => collectPeople();
