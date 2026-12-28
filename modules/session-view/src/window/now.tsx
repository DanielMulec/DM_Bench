import { useEffect, useState } from "react";

const tickMs = 1000;

/** The device's clock, in milliseconds since 1970, read anew once a second. */
export const useNowEachSecond = (): number => {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line dm-bench/no-use-effect -- the device's clock, once a second
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), tickMs);
    return () => clearInterval(timer);
  }, []);
  return now;
};
