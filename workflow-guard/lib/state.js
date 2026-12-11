// 每个 agent 的运行期状态：改过哪些文件、是否已验证、本轮的收尾纠正次数。
// 用 WeakMap 挂在 agent 对象上，agent 释放后状态随之回收。
const states = new WeakMap()

export function stateOf(agent) {
  let state = states.get(agent)
  if (state === undefined) {
    state = { dirty: new Map(), verified: false, steers: 0, turn: 0, warned: false }
    states.set(agent, state)
  }
  return state
}

/** 记录一次成功的文件写入/编辑；新改动会把“已验证”重新置为假。 */
export function recordEdit(agent, filePath) {
  const state = stateOf(agent)
  state.dirty.set(filePath, Date.now())
  state.verified = false
}

/** 测试通过：清空待验证改动。 */
export function recordVerified(agent) {
  const state = stateOf(agent)
  state.verified = true
  state.dirty.clear()
}

/** 本轮收尾纠正计数：换轮自动归零；达到上限后返回 false，由调用方放行。 */
export function takeSteer(state, turn, maxSteers) {
  const current = Number.isInteger(turn) ? turn : 0
  if (state.turn !== current) {
    state.turn = current
    state.steers = 0
    state.warned = false
  }
  if (state.steers >= maxSteers) return false
  state.steers += 1
  return true
}

/** 待验证文件列表（按编辑顺序）。 */
export function pendingChanges(state) {
  return [...state.dirty.keys()]
}
