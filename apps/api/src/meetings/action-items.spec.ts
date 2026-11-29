import { parseActionItems } from './action-items';

// Cada item vira uma sugestão de tarefa que alguém confirma num clique.
// Errar pra mais (nome de pessoa virando "tarefa", timestamp no título)
// enche o projeto de lixo; errar pra menos perde o que foi combinado na
// reunião.
describe('parseActionItems', () => {
  it('separa por linha e não transforma o nome do responsável em tarefa', () => {
    const raw = '**Giulia**\nEnviar a planta revisada para o cliente (12:40)\n- Confirmar medida da bancada\n\n**Ana**\n1. Orçar marcenaria (01:02:03)';
    expect(parseActionItems(raw)).toEqual([
      'Enviar a planta revisada para o cliente',
      'Confirmar medida da bancada',
      'Orçar marcenaria',
    ]);
  });

  it('aceita array de strings (formato não garantido pela documentação)', () => {
    expect(parseActionItems(['• Ligar para o marmorista', 'Revisar layout da sala'])).toEqual([
      'Ligar para o marmorista',
      'Revisar layout da sala',
    ]);
  });

  it('reunião sem itens de ação ou resumo ainda não gerado → nenhuma sugestão', () => {
    expect(parseActionItems(null)).toEqual([]);
    expect(parseActionItems(undefined)).toEqual([]);
    expect(parseActionItems('')).toEqual([]);
  });

  it('não repete o mesmo item e limita a quantidade', () => {
    expect(parseActionItems('A\nA\nB')).toEqual(['A', 'B']);
    const many = Array.from({ length: 50 }, (_, i) => `Item ${i}`).join('\n');
    expect(parseActionItems(many)).toHaveLength(30);
  });
});
