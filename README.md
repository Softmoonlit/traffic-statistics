# GUI.for.Clash 流量统计插件

这是一个给 GUI.for.Clash/Singbox 使用的流量统计插件，提供内置 Web UI，用来查看上传、下载、节点、策略组、域名和进程等流量统计信息。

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
