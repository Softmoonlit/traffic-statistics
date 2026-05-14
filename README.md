# GUI.for.Clash 流量统计插件

这是一个给 GUI.for.Clash/Singbox 使用的流量统计插件，提供内置 Web UI，用来查看上传、下载、代理分类、域名、最终节点、命中策略组和进程等流量统计信息。

## 页面能力

- 概览区域展示总上传、总下载、当前视图和统计月份。
- 流量统计明细以联合明细行展示根域名、域名、最终节点、命中策略组、进程、上传、下载和连接数。
- 支持按月份、日期和全部/代理/非代理作用域筛选。
- 支持通过关键词显式搜索根域名、域名、最终节点、命中策略组和进程。
- 支持按上传、下载和连接数排序，并支持分页查看。

## 使用方法

1. 使用仓库中的 `dist/plugin-traffic-statistics.js`。
2. 将它放到 GUI.for.Clash/Singbox 的插件目录。
3. 在 GUI.for.Clash/Singbox 中重新加载插件。
4. 点击插件入口打开统计页面。

如果需要自己构建：

```bash
npm run build
```

构建结果会输出到 `dist/plugin-traffic-statistics.js`。
