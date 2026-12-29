# list read 埋点口径

> 读 pocket.log 的 `list read ...` 行前先看这里。口径出处：`lib/bridge.js` 的 `listReadBucket`／`noteSessionListHostRead`／`logListBucket`／`fetchSessionListScoped`。本文件只记口径；引用读数须带日期与运行版本。

- `list read ttl-hit=… miss=… host=… rows=… ms=… bytes=…` 是按分钟分桶累加的冲刷行（按读开始时刻入桶；桶从建立起计时，下一次计数活动时冲刷退役桶），不是单次读数。
- `host`、`ms` 计入每一次真实 Host 往返（包括失败的读）；`rows`、`bytes` 只累加成功整表读的 items 数与其未压缩 JSON 字节。失败读的 rows/bytes 未知，不按 0 猜、不计入——`host` 大于成功次数是正常的，失败多时每 host 的行数/字节看起来会变小。
- `bytes` 是 Host 载荷中成功整表读 `items` 数组的未压缩 JSON 大小，不含外层结果封装与隧道压缩，不是手机收到的字节，只作相对量级比较。
- 带 `ids=` 的 `list read ids=…` 行是 scoped 读或缓存命中的单行日志，不进分钟桶；缓存命中不调 Host，host/rows/ms/bytes 全为 0；未命中时是 `host=1 rows=<返回行数> ms=… bytes=…`。
- 历史基线读数（如 0.4.58 时期）属时点读数，不在这里复写；引用前看 SNAPSHOT 指向的 `docs/snapshot-archive-20261222.md` 或重新实测。
