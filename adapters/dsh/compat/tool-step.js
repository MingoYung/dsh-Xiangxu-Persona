// Harness 0.3 captures exact definitions synchronously, before the async
// prompt/step hooks. Publish scoped entries while the preset is selected.
// A coordinator binds their implementations only after its own checks pass.
const stages = new WeakMap();

export function stagePersonaTools(agent, definitions) {
  const tools = agent.ctx?.tools;
  if (typeof tools?.getAll !== 'function' || !definitions) return;
  let stage = stages.get(agent);
  if (!stage) {
    stage = { pending: 0, handlers: new Map(), disposers: new Map() };
    stages.set(agent, stage);
    try {
      for (const definition of definitions) {
        const { name } = definition;
        const remove = tools.register({ ...definition, execute(args, exec) {
          const run = stage.handlers.get(name);
          if (!run || (exec?.agent && exec.agent !== agent)) {
            return { status: 'memory_unloaded', code: 'INSTANCE_UNLOADED', message: '人格实例尚未就绪或已停用' };
          }
          return run(args, exec);
        } });
        stage.disposers.set(name, remove);
      }
    } catch (error) {
      releaseUnused(agent, stage);
      throw error;
    }
  }
  stage.pending++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    stage.pending--;
    releaseUnused(agent, stage);
  };
}

function releaseUnused(agent, stage) {
  if (stage.pending || stage.handlers.size || stages.get(agent) !== stage) return;
  stages.delete(agent);
  for (const remove of stage.disposers.values()) remove();
  stage.disposers.clear();
}

export function bindPersonaTool(agent, definition, execute) {
  const stage = stages.get(agent);
  if (!stage) return agent.ctx.tools.register({ ...definition, execute });
  const name = definition.name;
  if (!stage.disposers.has(name) || stage.handlers.has(name)) throw new Error('Unexpected persona tool binding: ' + name);
  stage.handlers.set(name, execute);
  return () => {
    if (stage.handlers.get(name) === execute) stage.handlers.delete(name);
    releaseUnused(agent, stage);
  };
}
