/** Orçamento de uma fatia, em ms reais. 8 ms aqui ≈ 32 ms num celular 4× mais lento. */
const SLICE_BUDGET_MS = 8

const channel = new MessageChannel()
const pending: Array<() => void> = []
channel.port1.onmessage = () => pending.shift()?.()

/**
 * Uma macrotask adiante. MessageChannel porque `setTimeout` aninhado sofre clamp de ~4 ms e
 * centenas de fatias virariam segundos de espera. `scheduler.yield()` não serve: retoma antes
 * dos timers já vencidos, e o aquecimento da GPU, que depende deles, só andaria no fim do boot.
 */
export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    pending.push(resolve)
    channel.port2.postMessage(null)
  })
}

let sliceStart = 0

/**
 * Cede o main thread se a fatia atual já gastou o orçamento. Todo trabalho pesado de CPU chama
 * isto a cada lote, e nenhuma tarefa do boot dura o bastante para contar como "long task".
 */
export async function breathe(): Promise<void> {
  if (performance.now() - sliceStart < SLICE_BUDGET_MS) return
  await yieldToMain()
  sliceStart = performance.now()
}

/**
 * Chama `row` para cada linha de uma imagem, em lotes. O corpo do laço fica numa função síncrona
 * porque o V8 volta ao código sem otimização a cada `await` dentro de um laço quente.
 */
export async function eachRow(height: number, row: (y: number) => void): Promise<void> {
  for (let y = 0; y < height; y++) {
    if ((y & 31) === 0) await breathe()
    row(y)
  }
}

/**
 * Resolve depois que o navegador apresentou um quadro — um rAF seguido de um
 * yield cooperativo garante que o paint aconteceu e devolve o controle já fora
 * do ciclo de render.
 * Usado para pintar o véu de boot antes de qualquer trabalho pesado: sem isto
 * o primeiro paint disputa com a criação do contexto WebGL e perde.
 */
export async function afterFirstPaint(): Promise<void> {
  await new Promise(requestAnimationFrame)
  await yieldToMain()
}
