// Only the exact dedicated adapter opts in. An SDK controller never receives
// an authorization callback or extra input fields.
/** @typedef {import('./types.js').NativeContext['sessionController']} Controller */
/** @typedef {(input:Parameters<Controller['create']>[0],check:()=>Promise<void>)=>ReturnType<Controller['create']>} DedicatedCreate */
/** @type {WeakMap<Controller,DedicatedCreate>} */
const dedicatedCreates = new WeakMap();

/** @param {Controller} controller @param {DedicatedCreate} create */
export function bindDedicatedCreate(controller, create) {
  if (dedicatedCreates.has(controller))
    throw new Error('dedicated controller already bound');
  dedicatedCreates.set(controller, create);
}

/** @param {Controller} controller @param {Parameters<Controller['create']>[0]} input @param {()=>Promise<void>} [beforeCreate] */
export function createHostSession(controller, input, beforeCreate) {
  const dedicated = dedicatedCreates.get(controller);
  return dedicated && beforeCreate
    ? dedicated(input, beforeCreate)
    : controller.create(input);
}
