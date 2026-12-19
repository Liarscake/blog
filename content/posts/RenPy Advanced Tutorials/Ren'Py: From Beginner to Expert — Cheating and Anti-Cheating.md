+++
date = '2026-12-19T15:31:55+08:00'
draft = false
title = "Ren'Py从入门到入土：作弊与反作弊"
slug = "RenPy-Tutorial-2"
tags = ["Ren'Py"]
categories = ["Tutorial"]
+++

在开始前，需要提醒的是，这个系列并不真的是从**入门**开始，而是作为对于《 DDLC Mod 开发指南》之后的提升篇，涉及到对于 Ren'Py 的底层逻辑与代码改动，需要一定的 Ren'Py 开发经验与 Python 基础。对于初入者，本系列将不会对入门 Ren'Py 与 Mod 开发有任何的帮助，您应该在阅读《 DDLC Mod 开发指南》后阅读本系列。本系列旨在通过对 Ren'Py 底层代码的解读与介绍为想要提升自己的编程能力的人提供帮助。

同时需要注意的是，本栏目将以 Ren'Py 7.6.1 的源码作为基础。

本文假定您已经阅读过本系列第一篇文章。如果没有，您可以在前往阅读：[Ren'Py从入门到入土：游戏生命周期](../renpy-tutorial-1)

文中涉及的解包、修改存档等操作，仅用于**自己开发的游戏**或获得明确授权的测试。

---

欢迎来到系列的第二章：作弊与反作弊。

在上一章中，我们了解了 Ren'Py 游戏基本的游戏生命周期：游戏如何从 `*.py` 启动，如何读取 `environment.txt`，如何准备参数，如何加载 `rpe` 与 `rpa`，如何读取 `rpy` / `rpyc`，如何初始化存档令牌，如何进入 `_start`、`_invoke_main_menu`，最后如何退出。

我们会发现在 Ren'Py 中其实内置了一些功能，例如脚本锁（lock）。上一章，我们是从开发者的视角看这些流程的。而在这一章中，我们将从同时从玩家的视角出发。所有反作弊逻辑将会从”正“”反“两个部分讲解。”正“聚焦加固游戏反作弊，”反“聚焦对抗反作弊。

本章将从 Ren'Py 底层运行逻辑对游戏的反作弊功能进行介绍与实操，便于模组创作者选择加固自己的模组，也能让玩家更好的 anti-anticheat。

> [!NOTE]
> 这一章的目的并非将玩家当作“敌人”对待，而是防止玩家在生命周期的某个节点让程序做了计划外的代码。
> 
> 同样地，反作弊的目的是在同一个节点上，让这件修改程序变难，或者让修改可以被游戏自身发现。

## 视觉小说里的“作弊”？
在视觉小说里的“作弊”和动作游戏里的自瞄、透视这些对游戏平衡或可玩性造成大大破坏的行为不太一样。而在视觉小说中，玩家想做的事情通常很朴素：

- 跳过漫长的前置条件，直接看到隐藏剧情、真结局；
- 快速解锁 CG；
- 修改好感度；
- 跳过开场、标题画面，或者让游戏一启动就自动读某个存档；
- 修改、复制、分享别人的存档。

Ren'Py 恰好是对这些需求“友好型”的引擎：

- Python 解释性语言注定无法做到 C++ 原生编译反汇编的高门槛；
- 存档利用 pickle 对数据进行简单的序列化；
- RPA 只对数据进行压缩混淆，根据文件头很容易反混淆；
- 引擎内置开发者控制台；
- 社区 unrpyc、unrpa、UnRen 工具链的多样。

---

## 在开始之前：你真的需要反作弊吗？

在写任何一行反作弊代码之前，先思考下面三个问题：

1. **保护什么？** 是隐藏剧情？避免自己创作的 CG 被解包利用？玩家的存档安全？还是创造一个解谜类的游戏不希望玩家通过查看源代码的方式跳关？
2. **目的是为了防住谁？** 是只想查看隐藏 CG 的普通玩家，还是会解包、反编译的进阶玩家？
3. **代价是什么？** 任何防御都会增加开发难度。错误的、低质的防御机制可能误伤正常玩家，造成体验的下降，影响性能。

不同目标的防御价值也完全不同。例如：“画廊”本质上是体验设计，提高门槛提醒玩家“你不应这么做”便足以。

另一个方面想，只要 CG 文件在客户端，任何人想拿都能拿走，用机器码加密再租个服务器随时签发解密密钥，除了徒劳增加成本以及恶心玩家以外没有任何意义。

## 0x01：进攻与防守。

在 DDLC 中，Team Salvato 本身实现了自己的反作弊功能，其通过对比存档中的`anticheat`与`persistent.anticheat`的值是否一致判断玩家是否试图作弊，并且会拒绝读取这个存档。然而这个反作弊功能极其鸡肋，只能针对在替换了存档却没有一同替换`persistent`文件的情况，因此实际上这个反作弊功能与随之附上的彩蛋很少被触发。

而作弊的手段远不止于此，将上一章的生命周期列出可以被利用的攻击环节可以做成下表：

| 生命周期节点 | 作弊思路 | 可以布防的位置 |
| --- | --- | --- |
| 启动：`environment.txt`、传参 | 利用 `environment.txt` 跳过开场、标题、自动读档、注入环境变量；用自带 Python 绕过 exe 传参 | 不信任环境变量与参数；不依赖它们做关键判断 |
| 早期初始化：`.rpe`、`.rpa` | 利用 `.rpe` 的特性在启动早期执行 `autorun.py`；解包 `.rpa` 提取资源 | 禁止载入 `.rpe`；自定义 Archive Handler 提高工具门槛 |
| 脚本读取：`.rpy` / `.rpyc`、`lock.txt` | 反编译 `.rpyc`，改条件、改跳转；保留旧 `.rpyc` 恢复旧逻辑 | 只发布 `.rpyc`；清理孤立 `.rpyc`；`lock.txt`；脚本完整性自检 |
| 运行时：控制台、`--warp`、回滚 | 开发者控制台直接改变量、跳 label；`--warp` 跳行；利用回滚改选 | 关闭 `config.developer` / `config.console`；移除控制台键位；参数检查；合理使用回滚控制 |
| 存档与持久化：`.save`、`persistent` | 改 pickle 存档、改 `persistent` 解锁、复制他人存档 | 存档不变量校验、封签、蜜罐；存档令牌 |
| 内存 | Cheat Engine 扫描并修改数值 | 派生值/校验值、关键时刻自检；接受客户端不可信的现实 ~~（都改内存了你就认了吧）~~ |

---

## 0x02 进攻：沿生命周期找入口
### 2x01 启动阶段：`environment.txt`、参数与自带的 Python

#### `environment.txt`
上一章中，我们提到`renpy.bootstrap.bootstrap` 在启动时做的第一件事就是在 Ren'Py 目录（`renpy.exe` / `renpy.py` 所在目录，通常就是发行版根目录）寻找 `environment.txt`：如果存在，就把它当作 Python 文件执行，并把执行后命名空间里的变量同步进 `os.environ`。官方文档中也提到 Ren'Py 会在启动时读取 Ren'Py 目录下的 `environment.txt`，其中的值会作为环境变量的默认值。

这意味着，只要在游戏根目录中放一个这样的文件：

```python
# environment.txt（与 renpy.exe 同级）
RENPY_SKIP_SPLASHSCREEN = "1"
RENPY_SKIP_MAIN_MENU = "1"
RENPY_AUTO_LOAD = "1-1"
```

就能让游戏跳过开场、跳过主菜单，在启动时自动读取 `1-1` 号存档而无需修改游戏本体。

> [!HINT]
>`RENPY_SEARCHPATH` 可以追加搜索路径（其会进入 `config.searchpath`，影响 `rpe` 与 `rpa` 的加载），`RENPY_PATH_TO_SAVES` 可以改写存档目录，`RENPY_TIMEWARP` 可以加速或减慢游戏内的时间。对于带限时选项、按时长判定的事件，这些变量都可以被利用。

更值得注意的是：`environment.txt` 是**被当作 Python 执行的**。也就是说，它本身就是一个可以在游戏启动阶段执行任意代码的入口。因此，我们可以加以利用：

- 利用 `environment.txt` 设计隐藏内容的进入；
- 不要把任何密钥、验证逻辑或“是否正版”的判断放在环境变量里。

#### 参数传递
再看命令行。位置参数依次是 `basedir` 与 `command`；内置命令有 `run`、`lint`、`compile`、`rmpersistent`、`quit`，游戏还可以通过 `renpy.arguments.register_command()` 注册自己的命令。全局选项包括 `--savedir`、`--trace`、`--version`、`--compile`、`--keep-orphan-rpyc`、`--safe-mode` 等；`run` 命令还接受 `--warp <filename:linenumber>`，可以直接跳到指定文件、指定行处；

> [!NOTE]
> `--warp` 要求 `config.developer` 为真才会生效。
> 
> 上一章中提到，`renpy.exe` 并不会把它接收到的参数转发给 Python 可执行文件，因此要把参数传给 Ren'Py，需要绕开 exe，直接用 `lib/` 下对应平台的 Python 执行根目录的启动 `.py`，再传入 `basedir`、`command` 与选项。

### 2x02 资源与脚本：`.rpe`、`.rpa`、`.rpyc`

#### `.rpe`：Early Init 执行的扩展包

在 `renpy/main.py` 的 Early Init 阶段，Ren'Py 会遍历 `config.searchpath`（包括 `gamedir`、`common`，以及 `RENPY_SEARCHPATH` 追加的目录），对每个 `.rpe` 文件调用 `load_rpe()`：

```python
def load_rpe(fn):
    with zipfile.ZipFile(fn) as zfn:
        autorun = zfn.read("autorun.py")

    if fn in sys.path:
        sys.path.remove(fn)
    sys.path.insert(0, fn)
    exec(autorun, {'__file__': os.path.join(fn, "autorun.py")})
```

`.rpe` 是一个 zip 包，里面必须有 `autorun.py`。这段代码会在加载脚本之前、在游戏进程里执行。也就是说，只要把一个 `xxx.rpe` 放进 `game/`，就能在 `config.developer` 还是默认值的时候抢先执行任意 Python。到了这一步，后面所有运行时检查都只是摆设。

#### `.rpa`：简单的反混淆

`.rpa` 是 Ren'Py 的归档格式，分为 v1、v2、v3。Ren'Py 通过文件头判断版本；结合 `renpy/loader.py`：

- v1：使用 zlib 流作为头部，这里不展开；
- v2：文件头是 `RPA-2.0 <16 位十六进制偏移>`，从偏移处读取 zlib 压缩的 pickle 索引；
- v3：文件头是 `RPA-3.0 <16 位十六进制偏移> <8 位十六进制 key>`，同样从偏移处读取 zlib 压缩的 pickle 索引，但索引里每个条目的 `offset` 与 `dlen` 都与 key 做了异或。

key 明文写在文件头里，v3 的 `read_index()` 本身也是从文件头读出 `key`，再把索引里的偏移和长度异或回来。

因此，下面这几行就能读出 v3 归档的索引：

```python
# 仅用于理解 RPA v3 的结构
import pickle, zlib

def rpa3_index(path):
    with open(path, "rb") as f:
        head = f.read(40)
        assert head.startswith(b"RPA-3.0 ")
        offset = int(head[8:24], 16)
        key = int(head[25:33], 16)
        f.seek(offset)
        index = pickle.loads(zlib.decompress(f.read()))
    return {
        name: [(o ^ key, n ^ key) for o, n, *_ in entries]
        for name, entries in index.items()
    }
```

以此为基础，社区里的 `unrpa`、`rpatool` 以及 UnRen 之类的脚本可以把归档里的文件成批取出来，甚至不需要知道游戏的任何密码。


> [!HINT]
> 即使开发者修改了 Archive Handler，Ren'Py 本身的代码也并不会被加密，因此在游戏根目录的`renpy`文件夹下可以轻松地获取修改后的 Archive Handler。

#### `.rpyc` 与 `.rpy`：反编译与重打包

`renpy/script.py` 的 `load_script()` 是这样读取脚本的：

```python
self.load_appropriate_file(".rpyc", [ "_ren.py", ".rpy" ], dir, fn, initcode)
```

也就是说，`.rpyc` 优先于 `_ren.py` 与 `.rpy`。发布版通常只带编译后的 `.rpyc`，但通过社区工具（如 unrpyc，或 UnRen 脚本里集成的反编译流程），我们可以把它还原成接近原始的 `.rpy`。拿到 `.rpy` 之后，玩家可以改任意条件：

```renpy
# 原本
if trust >= 80 and cleared_chapter_3:
    jump true_ending

# 被改后
jump true_ending
```

然后用对应版本的 Ren'Py 重新编译，把新的 `.rpyc` 放回去（因为 `.rpyc` 优先，甚至不需要删掉原来的 `.rpy`）。这就是“一键解包”之后最常见的一类作弊：对逻辑进行修改。

### 2x03 运行阶段：控制台、`--warp`

开发者模式是 Ren'Py 给开发者准备的便携工具。当 `config.developer` 为真时：

- **Shift+O** 打开交互式控制台，可以执行 Ren'Py 语句和 Python，改变量、调用函数、跳转 label；
- **Shift+D** 打开开发者菜单；
- **Shift+R** 保存并重新加载脚本；
- **Shift+I** 检查鼠标下的可显示对象与样式。

对开发者来说，最危险的是控制台。玩家可以通过控制台随意地操控游戏。

控制台本质上就是一个可以随时运行的`.rpy`脚本。因此，游戏进程可以做的，控制台都能做。在控制台中，一样可以修改 `persistent`、把 `trust` 设成 100、调用 `renpy.jump("true_ending")`、执行任意 Python。

如果发布版因为测试疏忽留下了 `config.developer = True` 或 `config.console = True`，或者玩家通过解包/改脚本/放入 `.rpe` 把开关打开了，那么后面所有基于变量的防御都无从谈起。

`--warp` 可以在 `config.developer` 为真的前提下，它会让游戏尝试执行一条通往指定 `filename:line` 的路径，直接跳到那里。

### 2x04 存档与持久化：pickle 是把双刃剑

存档文件（例如 `1-1.save`）本质上是一个 zip。以 7.6.1 的 `renpy/loadsave.py` 为例，写入时包含：

- `log`：pickle 序列化后的游戏状态；
- `json`：元数据（存档名、Ren'Py 版本、`config.version`、`_game_runtime`、创建时间等）；
- `screenshot.png`：缩略图；
- `extra_info`：额外的存档名信息；
- `renpy_version`：Ren'Py 版本；
- `signatures`：存档令牌的签名。

游戏状态用 pickle 保存，这意味着它是 Python 的序列化数据，这带来了两类可能：

1. **改自己机器上的存档**。利用 Ren'Py 存档编辑器，可以解析 `log`，修改好感度、flag、章节数。
2. **改别人的存档再发给别人**。Ren'Py 的存档和 `persistent` 文件使用 pickle，意味着可以在 Ren'Py 加载存档过程中执行任意代码。

`persistent` 文件同样用 pickle 保存，位于存档目录下，用来跨存档保存数据。例如：解锁的画廊、听过的音乐、已读文本等。

玩家可以直接编辑 `persistent` 来伪造解锁，也可以用 `--savedir` 换一个存档目录，或者用 `rmpersistent` 命令清空它。

### 2x05 内存层：Cheat Engine

再往下就是进程内存。所有游戏状态最终都在 Ren'Py（也就是 Python）进程的堆里：整数、字符串、列表、字典、对象。Cheat Engine 一类工具可以扫描、定位并改写这些数值；对 Python 进程来说，这比直接改存档更“万能”，因为它改的是运行中的状态，不经过任何文件格式。

在单机 Ren'Py 游戏里，内存修改基本无法从引擎层面根治。

---

## 0x03 防守：在同一节点布防
### 3x01 发布卫生：关闭开发者模式

这是性价比最高的一步，却也是最常被忽略的一步。

#### 显式关闭开发入口

不要依赖 `config.developer = "auto"` 在打包后自动变成 `False`，`"auto"`时常抽风导致在不该开启开发者模式的时候开启。

在脚本中里放一个低优先级的“发布收尾”文件（例如 `game/zz_anticheat.rpy`），在 `init 999` 里显式关掉：

```renpy
init 999 python:
    config.developer = False
    config.console = False
    config.keymap["console"] = []
```

{{< admonition type=hint title="为什么是 `init 999`？" >}}
`config.console` 在 `00console.rpy` 里在 -1500 中定义的，实例在 1701 创建的。因此，把关闭动作放在 999，即可以保证它晚于所有游戏脚本的常规 init，又可以让它早于控制台实例的创建。
{{< /admonition >}}

`config.keymap["console"] = []` 通过清空快捷键的方式阻止开启控制台。

#### 只发布编译产物，清理孤立文件

- 用 Ren'Py 启动器的“构建发行版”流程发布，不要直接把项目目录压缩发出去；
- 确认发布包里的 `game/` 只有 `.rpyc` 等编译产物，没有 `.rpy`、`_ren.py`、`.rpym` 源码；
- 编译时留意 `--keep-orphan-rpyc`：它会保留那些已经没有对应 `.rpy` 的旧 `.rpyc`。如果你删过剧情文件、旧脚本又恰好带有解锁逻辑，它可能继续被加载。不要在不清楚后果的情况下把它带进发布流程；
- 发布前解压自己的发行包，确认 `game/` 里没有测试脚本、调试命令注册、`environment.txt`。

### 3x02 资源与脚本：提高解包和改写的成本

#### 禁止加载`.rpe`
前面提到，`.rpe`文件可以让玩家的代码在初始化阶段就被加载。从反作弊角度，`.rpe` 的结论很直接：**如果你不能阻止玩家往游戏目录里放文件，就不要把“防作弊”建立在“玩家的 Python 代码不会先跑”这个假设上。**
因此，我们可以直接禁用`.rpe`的加载。

#### 自定义 Archive Handler

`.rpa` 是混淆，若想要挡住 `unrpa`/`rpatool` 等工具，可以在引擎层增加或修改 Archive Handler。在 `renpy/loader.py` 里维护着一个 `archive_handlers` 列表，每个 handler 提供：

- `get_supported_extensions()`：支持的归档扩展名；
- `get_supported_headers()`：用于识别文件头的字节串；
- `read_index(infile)`：读取索引，返回与内置格式兼容的 `{名字: [(offset, dlen[, start]), ...]}`。

`index_archives()` 会按 `config.archives` 顺序尝试 handler 的头部，命中后调用 `read_index()`。这决定了两个工程约束：

1. handler 必须在 `index_archives()` 之前注册。 `game/*.rpy` 在 loader 初始化之后才开始加载，因此在`.rpy`中只能做到运行过程中加载 Archive；或者直接修改引擎；将注册逻辑放进启动早期会被执行的入口。例如：比如一个 `.rpe` 的 `autorun.py`。
2. 文件内容怎么读由 loader 决定。7.6.1 的 handler 只负责索引。读取会按`read_index()`返回的索引里的偏移、长度从归档里切字节。因此，自定义 handler 能改变容器格式、索引编码、文件头。若要加密文件内容，需要同时对`loader`进行修改。

#### 脚本锁与混淆

Ren'Py 提供了 `lock.txt` 机制。在`Script` 对象初始化时，会读取 `renpy.config.renpy_base + "/lock.txt"`。在解析 `.rpy` 时把 `data['key'] = self.key or 'unlocked'` 写入 `.rpyc`。

在使用`lock.txt`对文件加锁后，游戏加载 `.rpyc` 时，如果存在 `lock.txt` 而 `.rpyc` 的 key 对不上便会拒绝加载。

> [!HINT]
> 当我们给`.rpyc`加锁后删除`lock.txt`，会发现即使文件不存在，游戏依然会加载代码。但此时如果放入一个`key`值不同的`.rpyc`，游戏会直接拒绝加载崩溃。因此，可以通过上述方法避免`key`直接被读取的同时阻止外来`.rpyc`文件的加载。

另外还有版本校验：`.rpyc` 里保存着 `version`，与当前引擎的 `script_version` 不一致时会被丢弃。

因此，我们可以通过以下几种方式加固游戏：
- 开启 `lock.txt`，让未经加锁编译的 `.rpyc` 无法混入。
- 只发布 `.rpyc`，且发布前完整重编译一次，避免旧 `.rpyc` 残留。
- 对关键逻辑的命名做适度去语义化（例如不要用 `unlock_true_ending` 这种一目了然的名字）。
- 可以在 `init` 阶段加入对关键 `.rpyc` 的哈希自检：

```renpy
init -100 python:
    import hashlib

    # 每次发布构建后重新生成
    _AC_EXPECTED = {
        "script.rpyc": "…64位十六进制…",
    }

    def _ac_selfcheck():
        for fn, expected in _AC_EXPECTED.items():
            with renpy.open_file(fn) as f:
                digest = hashlib.sha256(f.read()).hexdigest()
            if digest != expected:
                _ac_flag("hash:" + fn)

```

>[!HINT]
> `renpy.open_file()`能在普通目录和归档里按 Ren'Py 的方式打开文件。

### 3x03 运行时：关入口、查参数

上一节中，我们利用 `init 999` 关闭了控制台。接下来是在运行时确认状态。

```rpy
init 999 python:
    def _ac_on_start():
        if config.developer or config.console:
            _ac_flag("developer-or-console")

        if getattr(renpy.game.args, "warp", None):
            # _ac_flag("warp")

        # 非 run 命令（lint/compile/自定义命令等）
        if getattr(renpy.game.args, "command", "run") != "run":
            _ac_flag("command")

    config.start_callbacks.append(_ac_on_start)
```

> [!HINT]
> `config.start_callbacks` 会在每次 `_start`（包括重开）时执行。`config.after_load_callbacks` 在读档后执行。`after_load` label会在回调函数执行完后运行。

<!-- ### 3x04 存档令牌：它到底保护谁？

这是本章最需要澄清的一节。上一章提到，Ren'Py 在启动流程中会初始化存档令牌、使用 ECDSA 算法、读取 `tokens` 来加载签名密钥与校验密钥；如果存档和 `persistent` 越改越离谱，令牌能让校验失败。于是很容易产生一个误解：**“把存档令牌打开，玩家就不能改存档作弊了。”** 事实并非如此。

先看 7.6.1 的 `renpy/savetoken.py` 到底做了什么。

#### 密钥在哪里

`savetoken.init_tokens()` 用 `path_to_saves(renpy.config.gamedir, "tokens")` 取目录。`path_to_saves()` 在收到显式 `save_directory="tokens"` 时会把它当作保存目录名，因此令牌目录实际位于玩家的 Ren'Py 数据目录下（Windows 通常是 `%APPDATA%\RenPy\tokens\`，Linux 通常是 `~/.renpy/tokens/`，设置了 `RENPY_PATH_TO_SAVES` 时在它下面）。

这里要修正上一章的一处描述：材料里说令牌从 `gamedir` 下的 `tokens` 文件夹加载；按 7.6.1 源码，`tokens` 走的是保存路径体系，不在游戏包内。这一点直接影响后面的结论。

在这个目录里，`security_keys.txt` 不存在时会被自动创建，里面是一条用 `ecdsa` 库生成的 NIST256p 密钥（`signing-key <base64 DER 私钥> <base64 DER 公钥>`）。启动时：

- `signing-key` 行会同时加入 `signing_keys` 与 `verifying_keys`；
- `verifying-key` 行只加入 `verifying_keys`；
- `config.save_token_keys` 里的 base64 DER 公钥也会被加入 `verifying_keys`。它只能加**校验**密钥（7.6.1 的源码会因为放入了私钥而报错并提示应提供 verifying key），用途是让创作者分发“官方存档”给玩家，而玩家无需看到“未知令牌”的提示。

换句话说，**签名私钥在玩家自己的机器上**。玩家用游戏正常保存的每个存档，都由玩家本机的密钥签名；游戏只是验证“这个存档是否由本机信任的密钥签过”。

#### 签名与校验

保存时，`loadsave.py` 把 `renpy.savetoken.sign_data(self.log)` 写进 zip 的 `signatures` 条目。注意，只签 `log`，不签 `json`、截图或 `extra_info`。

读档时，`renpy.loadsave.load()` 调用 `check_load(log, signatures)`：

1. 没有启用令牌（目录或密钥不存在）、或在 Web 端，直接放行；
2. 用信任的密钥验签，成功则放行；
3. 失败时调用 `gui.UNKNOWN_TOKEN` 询问玩家是否仍要加载；
4. 如果签名里带有当前未知的校验密钥，再询问是否信任（`gui.TRUST_TOKEN`），同意则把它追加进 `security_keys.txt`；
5. 如果完全没有签名，玩家确认后放行；有签名但验不过，拒绝。

旧的、没有签名的存档，会在首次升级时被批量补签一次（由 `upgraded.txt` 记录每个存档目录是否已处理）。

#### 所以它能挡什么，不能挡什么

它能挡：

- 别人发来的、被改过的存档让你无感知地加载（至少会弹提示）；
- 某些恶意修改的 pickle 存档（配合“未知令牌”提示，提高安全性）；
- 玩家自己用粗糙的工具改了 `.save` 后直接放回去——因为 `log` 变了，签名对不上，会被拒绝。

它挡不住：

- 玩家在游戏内通过控制台、`.rpe` 或改 `.rpyc` 执行代码后重新保存——新存档会用玩家本机的密钥重新签名；
- 删除 zip 里的 `signatures` 条目后重新打包——没有签名时，玩家只需在提示里点确认就会加载；
- 玩家直接编辑 `security_keys.txt` 或替换本机密钥；
- 内存修改；
- 读取 `config.save_directory` 为 `None` 时（此时根本不做检查）。

结论是：**存档令牌是给玩家用的存档安全机制，不是开发者的反作弊机制。** 它防的是“别人的坏存档”，不是“玩家自己改自己的游戏”。把它当成反作弊宣传，既误导自己，也会伤害正常玩家的体验。

另外补一个版本注记：在较新的 Ren'Py（8.6.3 及之后）文档中，存档签名同时支持 ML-DSA-65 与 ECDSA，并新增了 `config.save_token_ecdsa` 控制是否继续写 ECDSA 签名。7.6.1 只有 ECDSA；如果你阅读新版文档，不必对不上号。

如果你确实想利用这套体系做点正面的事，正确用法是：在自己的机器上生成密钥，导出**公钥**，把 base64 之后的公钥放进 `config.save_token_keys`，随游戏发布；然后用同一把密钥为你要提供的官方存档签名。玩家加载这些官方存档时不会看到“未知令牌”的警告。 -->

### 3x04 校验：存档不变量、封签与蜜罐

在自己的游戏状态里做一致性校验，虽然拦不住解包的玩家，但能拦住绝大多数改存档、改数值的尝试。

#### 读档后校验不变量

最朴素也最有效的方法，是对关键状态做交叉检查。比如好感度 `trust`、章节 `chapter`、关键 flag：

```renpy
init python:
    def _ac_after_load():
        problems = []

        # 例：章节与 flag 的矛盾
        if store.cleared_chapter_3 and store.chapter < 3:
            problems.append("chapter")
        # 例：数值越界
        if not (0 <= store.trust <= 100):
            problems.append("trust")

        for p in problems:
            _ac_flag("invariant:" + p)

        if problems:
            # 如何处理
            ...

    config.after_load_callbacks.append(_ac_after_load)
```

对已经矛盾的状态，具体怎么处理（修正到合法值、锁真结局、还是只记录）取决于游戏设计。

> [!WARN]
> 不要因为检测到异常就让游戏崩溃或清空玩家存档，那会误伤因为版本迁移、bug 或旧存档而产生的不一致。

#### 给关键数值加“封签”

封签（seal）就是给关键数值算一个校验值，和数值存在一起；改数值而不改封签，就会被发现。它不是密码学意义上的 MAC（密钥在客户端），但对只改存档的手改足够了：

```renpy
init -100 python:
    default points = 0

    import hashlib

    _AC_SEAL_KEY = b"replace-me-with-a-random-string"
    _seal = {}

    def _ac_seal(value):
        raw = _AC_SEAL_KEY + b"|" + str(int(value)).encode("utf-8")
        return int(hashlib.sha256(raw).hexdigest()[:16], 16)

    def _ac_set(name, value):
        setattr(store, name, value)
        _seal[name] = _ac_seal(value)

    def _ac_check(name):
        if _ac_seal(getattr(store, name)) != _seal.get(name):
            _ac_flag("variable")
            return False
        return True

_ac_set("points", 0)
```

封签可以自行修改格式，如：“数值 + 章节 + 关键 flag”。

之后所有修改点数的地方都走 `_ac_set()`，而不是直接写 `points`。校验可以放在 `after_load` 里。

#### 蜜罐变量

蜜罐是更主动的一层。通过在全局变量中放一个看起来很重要、实际上不参与任何正确逻辑的变量（例如 `secret_unlock`），如果它意外地变成了非默认值，说明有人在盲改变量，随即 `_ac_flag("honeypot")`。

蜜罐的方式误报率极低，成本也低，但请注意不要据此自动删除玩家存档或做破坏性动作。

---

## 0x04 实战：一份可改造的 `zz_anticheat.rpy`

下面把前面的内容整理成一份可以直接放进项目的模板。它演示的是思路，不是万能药；请按自己的游戏结构修改。

```rpy
# game/zz_anticheat.rpy
# 示例基于 Ren'Py 7.6.1。
# 请修改 _AC_SEAL_KEY、字段名与处理策略后再使用。

init -100 python:
    default points = 0

    import hashlib
    import os

    # 本次运行中检测到的异常。
    _ac_flags = set()

    def _ac_flag(what):
        if what not in _ac_flags:
            _ac_flags.add(what)
            print("anticheat: %s" % what)

    _AC_SEAL_KEY = b"replace-me-with-a-random-string"
    _seal = {}

    def _ac_seal(value):
        raw = _AC_SEAL_KEY + b"|" + str(int(value)).encode("utf-8")
        return int(hashlib.sha256(raw).hexdigest()[:16], 16)

    def _ac_set(name, value):
        setattr(store, name, value)
        _seal[name] = _ac_seal(value)

    def _ac_check(name):
        if _ac_seal(getattr(store, name)) != _seal.get(name):
            _ac_flag("variable")
            return False
        return True

    _ac_set("points", 0)

init 999 python:
    # 关掉开发者开关、控制台与默认控制台键位。
    # init 999 晚于普通游戏 init，早于 00console.rpy 的 init 1701。
    config.developer = False
    config.console = False
    config.keymap["console"] = []

    # 检查函数
    def _ac_on_start():
        if config.developer or config.console:
            _ac_flag("developer-or-console")

        args = renpy.game.args
        if getattr(args, "warp", None):
            _ac_flag("warp")
        if getattr(args, "command", "run") != "run":
            _ac_flag("command")

        for name in ("RENPY_SEARCHPATH", "RENPY_TIMEWARP", "RENPY_AUTO_LOAD"):
            if os.environ.get(name):
                _ac_flag("env:" + name)

    config.start_callbacks.append(_ac_on_start)

    # 读档后校验关键数值的封签；不一致标记。
    def _ac_after_load():
        if not _ac_check("points"):
            _ac_flag("variable")

    config.after_load_callbacks.append(_ac_after_load)
```

（本章示例代码与源码分析基于 Ren'Py 7.6.1；相关文档可参见 Ren'Py 的 Lifecycle、Developer Tools、Command Line Interface、Security、Saving/Loading/Rollback 与 Configuration Variables 页面。）

---

## 主要参考

- Ren'Py 文档：Lifecycle of a Running Ren'Py Game、Developer Tools、Command Line Interface、Security、Environment Variables、Saving/ Loading/ Rollback、Configuration Variables
- Ren'Py 7.6.1 源码：`renpy/savetoken.py`、`renpy/main.py`、`renpy/loader.py`、`renpy/script.py`、`renpy/loadsave.py`、`renpy/arguments.py`、`renpy/config.py`、`renpy.py`
- Ren'Py 7.6.1 公共脚本：`renpy/common/00start.rpy`、`renpy/common/00console.rpy`、`renpy/common/00keymap.rpy`
