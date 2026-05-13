/**
 * 构建脚本：将独立 UI 嵌入到插件 JS 中
 *
 * 使用方法：
 *   node build.js          # 构建生产版本（嵌入 UI）
 *   node build.js --dev    # 仅复制插件源码，不嵌入 UI
 */

const fs = require('fs')
const path = require('path')

const args = process.argv.slice(2)
const isDev = args.includes('--dev')

const HTML_FILE = path.join(__dirname, 'standalone', 'index.html')
const PLUGIN_FILE = path.join(__dirname, 'plugin-traffic-statistics.js')
const DIST_DIR = path.join(__dirname, 'dist')
const OUTPUT_FILE = path.join(DIST_DIR, 'plugin-traffic-statistics.js')

// 确保输出目录存在
if (!fs.existsSync(DIST_DIR)) {
  fs.mkdirSync(DIST_DIR, { recursive: true })
}

if (!fs.existsSync(PLUGIN_FILE)) {
  console.error('缺少插件源码文件: plugin-traffic-statistics.js')
  process.exit(1)
}

let pluginContent = fs.readFileSync(PLUGIN_FILE, 'utf-8')

if (isDev) {
  fs.writeFileSync(OUTPUT_FILE, pluginContent, 'utf-8')
  console.log('开发版本构建完成！')
  console.log(`输出文件: ${OUTPUT_FILE}`)
  process.exit(0)
}

if (!fs.existsSync(HTML_FILE)) {
  console.error('缺少唯一 UI 源文件: standalone/index.html')
  process.exit(1)
}

const htmlContent = fs.readFileSync(HTML_FILE, 'utf-8')
const escapedHtml = htmlContent
  .replace(/\\/g, '\\\\')
  .replace(/`/g, '\\`')
  .replace(/\$/g, '\\$')

const embeddedUI = `// 内置 UI（由构建脚本自动生成，请勿手动修改）
const getEmbeddedUI = () => {
  return \`${escapedHtml}\`
}`

const regex = /\/\/ 内置 UI[\s\S]*?const getEmbeddedUI = \(\) => \{[\s\S]*?\n\}/

if (regex.test(pluginContent)) {
  pluginContent = pluginContent.replace(regex, embeddedUI)
} else {
  console.warn('警告：未找到 getEmbeddedUI 函数，请检查插件源码文件')
  process.exit(1)
}

// 写入输出文件
fs.writeFileSync(OUTPUT_FILE, pluginContent, 'utf-8')

console.log('生产版本构建完成！')
console.log(`输出文件: ${OUTPUT_FILE}`)
console.log(`UI 大小: ${(escapedHtml.length / 1024).toFixed(2)} KB`)
