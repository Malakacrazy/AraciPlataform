import { pathFromPublicUrl } from './object-storage';

// pathFromPublicUrl decide o que pode virar pedido de EXCLUSÃO no bucket.
// O que está em jogo: um imageUrl de loja (hotlink) ou de outro projeto
// nunca pode ser interpretado como arquivo nosso, e um caminho com ".."
// não pode escapar do bucket.
describe('pathFromPublicUrl', () => {
  const base = 'https://abc.supabase.co';

  beforeAll(() => {
    process.env.STORAGE_SUPABASE_URL = `${base}/`;
    process.env.STORAGE_SUPABASE_SERVICE_KEY = 'chave-de-teste';
    process.env.STORAGE_BUCKET = 'produtos';
  });

  afterAll(() => {
    delete process.env.STORAGE_SUPABASE_URL;
    delete process.env.STORAGE_SUPABASE_SERVICE_KEY;
    delete process.env.STORAGE_BUCKET;
  });

  it('extrai o caminho de uma cópia do nosso bucket', () => {
    expect(
      pathFromPublicUrl(
        `${base}/storage/v1/object/public/produtos/products/acc/p1-abc.png`,
      ),
    ).toBe('products/acc/p1-abc.png');
  });

  it('ignora hotlink de loja, outro bucket e outro projeto', () => {
    expect(
      pathFromPublicUrl('https://www.tokstok.com.br/img/sofa.png'),
    ).toBeNull();
    expect(
      pathFromPublicUrl(`${base}/storage/v1/object/public/outro-bucket/x.png`),
    ).toBeNull();
    expect(
      pathFromPublicUrl(
        'https://xyz.supabase.co/storage/v1/object/public/produtos/x.png',
      ),
    ).toBeNull();
    expect(pathFromPublicUrl(null)).toBeNull();
  });

  it('recusa caminho que tenta sair do bucket', () => {
    expect(
      pathFromPublicUrl(`${base}/storage/v1/object/public/produtos/../segredo`),
    ).toBeNull();
  });

  it('sem storage configurado, nada vira exclusão', () => {
    const saved = process.env.STORAGE_BUCKET;
    delete process.env.STORAGE_BUCKET;
    expect(
      pathFromPublicUrl(
        `${base}/storage/v1/object/public/produtos/products/x.png`,
      ),
    ).toBeNull();
    process.env.STORAGE_BUCKET = saved;
  });
});
