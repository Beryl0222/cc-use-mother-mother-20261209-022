# 展陈家具材料护照复核台

这是一套虚构展会的离线材料复核程序。展具可能共用同一子装配，不同供应商和实验室分开交材料。值班人员先看收到的完整原件，再核对展期用途能否使用某件家具。任何样例均为合成，不对应真实认证。

## 使用

需要 Node.js 22 或更新版本。使用 npm ci 安装锁定的 TypeScript 编译依赖。npm run build 编译，npm test 执行自动测试，npm run acceptance 使用临时目录走完两次签发和原件复算。编译后通过 npm run passport -- operation 启动。测试的 reference.ts 包含可在本地生成的样例。

将输入件放在同一个清单目录下或其子目录。清单的 volumes 数组每项给出唯一 id 和相对 file。输入的 --width 为流读取块大小，范围 1 到 1048576 字节，独立于原件如何分帧。

| 操作 | 参数与作用 |
| --- | --- |
| catalog | --volumes、--policy、--at。展示来源状态、未受理原因和当前已认可的材料、部件与样件。 |
| assembly | 同 catalog，另给 --product。查看总质量、再生成分、不可无损拆分的质量、第一层位置和构成核对值。 |
| recovery | 同 assembly，另给 --path。路径用斜杠分隔的真实部件位置编号，列出到该位置的连接以及首个永久连接。 |
| review | 同 assembly，另给 --use。展示用途是否具备签发条件和拒绝依据。 |
| issue | 同 review，另给 --issue 和 --out。生成至一个新文件，拒绝覆盖现有档案。 |
| verify | --volumes、--archive。按档案中固定的规则和时点从原件重做签发，并定位差别。 |
| compare | --prior、--archive。比较同项目、展具与用途先后两份签发的汇总值、物料、检验及引用变化。 |
| evidence | --volumes、--archive、--reference。查该发版使用的部件、材料或报告所对应的原始记录范围及全文。 |

## 原件格式

原件开头是十六进制字节 47 44 50 01。每帧由一个类型字节、4 字节大端正文长度、UTF-8 JSON 正文、32 字节二进制 SHA-256 组成。SHA-256 覆盖类型、长度与正文。帧类型约定为 1 开卷，2 材料，3 部件，4 样件，5 撤回，255 合卷。记录长度须为 1 到 65536 字节，原件至多 32 MiB，单卷至多 12000 条业务记录。

开卷记录有 supplier、volume 与 received，其中 received 是分站确认的接收分钟。合卷有 count 和 body，body 是所有业务帧摘要的原始字节拼接后再算的 SHA-256 十六进制值。接收时按复核分钟挑选符合条件的卷。同一供应方同卷号的同件重复输入按标签排序只记一份。不同摘要竞争时分别标记并隔离，不采用其中任何一份。不完整的卷也不生效。原件未保留或原来的标签发生变化，可能不能复核旧档案。

## 业务字段及计算

- 材料包含 id、revision、name、group、recycled。recycled 单位是万分比。
- 部件包含 id、revision、name、material、mass、components。mass 单位为克，表示这一部件自身的材料贡献，不含子部件。没有自身材料时填 null 和 0。每个子部件位置给出 slot、part、quantity 和 connection，连接值为 clip、screw 或 adhesive。
- 样件包含 id、revision、name、part、partRevision、composition、use、validFrom、validUntil、load、cycles。composition 由待检验件的 assembly 输出。validFrom 包含起点，validUntil 不含终点。load 与 cycles 使用该虚构用途约定的整数。
- 撤回记录有 subject、id、revision、reason。subject 为 material、part 或 test。待更正的旧件可以在更高的连续版本补交，原件仍保留。
- 规则包含 programme、suppliers 和 use。每个供应方的 role 为 supplier、workshop 或 lab。用途设置 id、labCount、minLoad、minCycles、minRecycled、maxMass、maxBonded。

同一记录首个认可的供应方负责之后的连续版本。过早收到的跳号不生效，同分钟的冲突不按接收顺序裁决。多个部件位置引用同一子部件时按数量分别计入。永久连接下的整个子树计作不可无损拆分，嵌套永久连接不会重复增加同一份质量。再生成分和永久连接的限制以精确数值比较，显示的万分比向下截取。

样件必须针对相同的展开材料构成、主件版本、用途和复核时点，两份来自同一实验室的报告只算一次独立实验室。如果还有同样适用却未达到限值的样件，暂不签发。既有护照通过当时的规则、材料版本及准确出处重新核对。护照核对值适用于离线复算。

正常退出为 0。用途没有满足规则时 review 以 2 退出，仍打印审核结果。verify 发现已通过解析的档案与重算结果不符，或 evidence 查不到引用，退出 3。输入格式、失败的签发、文件与参数问题以 1 退出。
