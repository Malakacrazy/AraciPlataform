import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  fetchImageSafely,
  isPrivateAddress,
  ImageFetchError,
} from './image-fetch';

// O servidor busca URLs que chegam do navegador (imagem capturada pelo
// Captura). O que está em jogo é SSRF: se um destes endereços passar, a
// API baixaria -- e guardaria num bucket público -- conteúdo da rede
// interna do Render ou o endpoint de metadados da nuvem.
describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.28.158.118', // IP da rede interna do Render visto no log de deploy
    '172.16.5.4',
    '192.168.0.10',
    '169.254.169.254', // metadados da nuvem
    '100.64.1.1',
    '0.0.0.0',
    '::1',
    '::ffff:127.0.0.1',
    'fd12:3456::1',
    'fe80::1',
    'não-é-ip',
  ])('bloqueia %s', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '200.147.67.142', '172.32.0.1', '2804:14c:5b80::1'])(
    'permite endereço público %s',
    (ip) => {
      expect(isPrivateAddress(ip)).toBe(false);
    },
  );
});

describe('fetchImageSafely', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/redirect-file') {
        res.writeHead(302, { Location: 'file:///etc/passwd' });
        return res.end();
      }
      if (req.url === '/html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end('<html></html>');
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    delete process.env.IMAGE_MIRROR_ALLOW_PRIVATE_HOSTS;
  });

  it('recusa buscar em localhost / IP literal privado', async () => {
    delete process.env.IMAGE_MIRROR_ALLOW_PRIVATE_HOSTS;
    await expect(fetchImageSafely(`${base}/img.png`)).rejects.toBeInstanceOf(
      ImageFetchError,
    );
    await expect(
      fetchImageSafely('http://localhost:1/x.png'),
    ).rejects.toBeInstanceOf(ImageFetchError);
  });

  it('recusa protocolo que não é http(s)', async () => {
    await expect(fetchImageSafely('file:///etc/passwd')).rejects.toThrow(
      'Protocolo não permitido',
    );
  });

  // O stub roda em 127.0.0.1, então daqui pra baixo a flag de teste
  // libera endereço privado -- o que se prova é o resto da guarda.
  it('cada salto de redirect passa de novo pela validação (redirect pra file:// é barrado)', async () => {
    process.env.IMAGE_MIRROR_ALLOW_PRIVATE_HOSTS = 'true';
    await expect(fetchImageSafely(`${base}/redirect-file`)).rejects.toThrow(
      'Protocolo não permitido',
    );
  });

  it('só aceita conteúdo de imagem -- página HTML no lugar da foto não é guardada', async () => {
    process.env.IMAGE_MIRROR_ALLOW_PRIVATE_HOSTS = 'true';
    await expect(fetchImageSafely(`${base}/html`)).rejects.toThrow(
      'não é uma imagem',
    );
    const image = await fetchImageSafely(`${base}/img.png`);
    expect(image.extension).toBe('png');
    expect(image.bytes.length).toBe(4);
  });
});
