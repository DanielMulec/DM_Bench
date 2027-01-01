const stateName = /^[a-z]+(?:-[a-z0-9]+)*$/u;

export const newShotNames = () => {
  const taken = new Set<string>();
  return {
    take: (name: string): void => {
      if (!stateName.test(name)) {
        throw new Error(
          `The shot "${name}" is not named by its state: write words in lower case, joined by "-", with no number in front.`,
        );
      }
      if (taken.has(name)) {
        throw new Error(`Two shots are named "${name}": name each by its own state.`);
      }
      taken.add(name);
    },
  };
};
