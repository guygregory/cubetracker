import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {extname} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = new URL('../',import.meta.url)
const types = {'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.woff2':'font/woff2','.svg':'image/svg+xml'}
export function serve(port = 0) {
  return createServer(async (req,res) => {
    try {
      const path = new URL(req.url,'http://localhost').pathname
      if (path !== '/' && !/^\/(?:index\.html|(?:src|vendor)\/[\w.-]+)$/.test(path)) throw Error()
      const file = path === '/' ? 'index.html' : path.slice(1)
      const data = await readFile(new URL(file,root))
      res.writeHead(200,{'Content-Type':types[extname(file)] || 'text/plain'})
      res.end(data)
    } catch { res.writeHead(404).end() }
  }).listen(port,'127.0.0.1')
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = serve(Number(process.env.PORT || 3000))
  server.on('listening',() => console.log('Cube Tracker listening on port',server.address().port))
}
