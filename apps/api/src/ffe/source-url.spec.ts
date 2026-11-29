import { normalizeSourceUrl } from './source-url';

// O que está em jogo: duas URLs que normalizam igual viram UM produto no
// catálogo (o reenvio do Captura atualiza em vez de duplicar). Errar pra
// "iguais demais" sobrescreve o preço de um produto com o de outro;
// errar pra "diferentes demais" duplica o catálogo.
describe('normalizeSourceUrl', () => {
  const base = 'https://www.tokstok.com.br/sofa-3-lugares/p';

  it('trata link de campanha e link direto como o mesmo produto', () => {
    expect(
      normalizeSourceUrl(
        `${base}?utm_source=instagram&utm_medium=social&utm_campaign=bf`,
      ),
    ).toBe(base);
    expect(normalizeSourceUrl(`${base}?gclid=abc123`)).toBe(base);
    expect(normalizeSourceUrl(`${base}?fbclid=xyz`)).toBe(base);
  });

  it('ignora âncora e caixa do host', () => {
    expect(
      normalizeSourceUrl(
        'https://WWW.TOKSTOK.COM.BR/sofa-3-lugares/p#avaliacoes',
      ),
    ).toBe(base);
  });

  it('mantém parâmetros que escolhem a variante -- cores diferentes não são o mesmo produto', () => {
    const azul = normalizeSourceUrl(`${base}?cor=azul&utm_source=x`);
    const verde = normalizeSourceUrl(`${base}?cor=verde`);
    expect(azul).toBe(`${base}?cor=azul`);
    expect(azul).not.toBe(verde);
  });

  it('a ordem dos parâmetros não cria produto novo', () => {
    expect(normalizeSourceUrl(`${base}?b=2&a=1`)).toBe(
      normalizeSourceUrl(`${base}?a=1&b=2`),
    );
  });

  it('barra final sem query é a mesma página', () => {
    expect(normalizeSourceUrl('https://loja.com.br/produto/123/')).toBe(
      'https://loja.com.br/produto/123',
    );
    expect(normalizeSourceUrl('https://loja.com.br/')).toBe(
      'https://loja.com.br/',
    );
  });

  it('entrada que não é URL volta intacta (o zod já barra antes, mas não lança aqui)', () => {
    expect(normalizeSourceUrl('não é url')).toBe('não é url');
  });
});
