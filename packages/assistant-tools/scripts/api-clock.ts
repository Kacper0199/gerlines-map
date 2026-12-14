const at = process.env.API_CLOCK_AT;

if (at !== undefined && at !== "") {
  const target = Date.parse(at);
  if (!Number.isFinite(target)) throw new Error("API_CLOCK_AT must be an ISO instant");
  const RealDate = Date;
  const offset = target - RealDate.now();

  class ShiftedDate extends RealDate {
    constructor(...args: [] | ConstructorParameters<DateConstructor>) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }

    static override now(): number {
      return RealDate.now() + offset;
    }
  }

  globalThis.Date = ShiftedDate as DateConstructor;
}
