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

我们会发现在 Ren'Py 中其实内置了一些功能，例如脚本锁（lock）。在本章中，所有的反作弊逻辑将会从”正“”反“两个部分讲解。”正“聚焦加固游戏反作弊，”反“聚焦对抗反作弊。

本章将从 Ren'Py 底层运行逻辑对游戏的反作弊功能进行介绍与实操，便于模组创作者选择加固自己的模组，也能让玩家更好的 anti-anticheat。

> [!NOTE]
> 反作弊的目的不应将玩家当作“敌人”对待，而应专注于防止程序在生命周期的某个节点执行计划外的代码。
> 
> 反作弊的目的是让修改程序变难，或者让修改可以被游戏自身发现。

## 视觉小说里的“作弊”？
在视觉小说里的“作弊”和动作游戏里的自瞄、透视这些对游戏平衡或可玩性造成大大破坏的行为不太一样。在视觉小说中，玩家想要作弊的原因往往是以下几个：

- 跳过漫长的前置条件，直接看到隐藏剧情、真结局；
- 快速解锁 CG；
- 修改好感度；
- 修改、复制、分享别人的存档。

而 Ren'Py 恰是这些需求“友好型”的引擎：

- Python 解释性语言注定无法做到 C++ 原生编译反汇编的高门槛；
- 存档利用 pickle 对数据进行简单的序列化；
- RPA 只对数据进行压缩混淆，根据文件头很容易反混淆；
- 引擎内置开发者控制台；
- 社区 unrpyc、unrpa、UnRen 工具链的多样。

---

## 在开始之前：你真的需要反作弊吗？

在开始本章的正式内容之前，你应该先思考下面的问题：

1. **为了什么而保护？** 隐藏剧情？避免自己创作的 CG 被解包利用？还是解谜类的游戏不希望玩家通过查看源代码的方式跳关？
2. **代价是什么？** 任何防御都会增加开发难度。错误的、低质的防御机制可能误伤正常玩家，造成体验的下降，影响性能。

不同目标的防御价值也完全不同。例如：“画廊”本质上是体验设计，提高门槛提醒玩家“你不应这么做”便足以。

而从另一个方面想，只要 CG 文件在客户端，任何人想拿都能拿走，用机器码加密再租个服务器随时签发解密密钥，除了徒劳增加成本以及恶心玩家以外没有任何意义。

## 0x01 进攻与防守

在 DDLC 中，Team Salvato 本身实现了自己的反作弊功能，其通过对比存档中的`anticheat`与`persistent.anticheat`的值是否一致判断玩家是否试图作弊，并且会拒绝读取这个存档。然而这个反作弊功能极其鸡肋，只能针对在替换了存档却没有一同替换`persistent`文件的情况，因此实际上这个反作弊功能与随之附上的彩蛋很少被触发。

但作弊的手段远不止于替换存档这么简单。我们可以列出以下可能被利用的攻击环节：

| 生命周期节点 | 作弊思路 | 可以布防的位置 |
| --- | --- | --- |
| Stage 1 + Stage 2 Init 1：`environment.txt`、传参 | 利用 `environment.txt` 跳过开场、标题、自动读档、注入环境变量；用自带 Python 绕过 exe 传参 | 不信任环境变量与参数；不依赖它们做关键判断 |
| Loader Init 阶段：`.rpe`、`.rpa` | 利用 `.rpe` 的特性在启动早期执行 `autorun.py`；解包 `.rpa` 提取资源 | 禁止载入 `.rpe`；自定义 Archive Handler 提高工具门槛 |
| Script Loading 阶段：`.rpy` 与 `.rpyc`、`lock.txt` | 反编译 `.rpyc`，改条件、改跳转；保留旧 `.rpyc` 恢复旧逻辑 | 只发布 `.rpyc`；清理孤立 `.rpyc`；`lock.txt`；脚本完整性自检 |
| Stage 3 运行时：控制台、`--warp`| 开发者控制台直接改变量、跳 label；`--warp` 跳行 | 关闭 `config.developer` 与 `config.console`；移除控制台键位；参数检查 |
| 存档与持久化：`.save`、`persistent` | 改 pickle 存档、改 `persistent` 解锁、复制他人存档 | 存档不变量校验、封签、蜜罐；存档令牌 |

---

## 0x02 进攻
### 2x01 Stage 1 + Stage 2 Init 1

#### `environment.txt`
上一章中，我们提到`renpy.bootstrap.bootstrap` 在启动时做的第一件事就是在游戏根目录下寻找 `environment.txt`。如果存在，就把它当作 Python 文件执行，并把执行后命名空间里的变量同步进 `os.environ`。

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

还记得 `environment.txt` 本身就是被当作 Python 执行的吗？也就是说，它本身就是一个可以在游戏启动阶段执行任意代码的入口。因此，我们可以加以利用：

- 利用 `environment.txt` 设计隐藏内容的进入；
- 不要把任何密钥、验证逻辑或“是否正版”的判断放在环境变量里。

#### 参数传递
命令行中位置参数依次是 `basedir` 与 `command`。

其中 `command` 有 `run`、`lint`、`compile`、`rmpersistent`、`quit`，开发者还可以通过 `renpy.arguments.register_command()` 注册自己的命令。

全局选项包括 `--savedir`、`--trace`、`--version`、`--compile`、`--keep-orphan-rpyc`、`--safe-mode` 等。

`run` 命令还可以接受 `--warp <filename:linenumber>`，直接跳到指定文件、指定行处；

> [!NOTE]
> `--warp` 要求 `config.developer` 为真才会生效。
> 
> 上一章中提到，`renpy.exe` 并不会把它接收到的参数转发给 Python 可执行文件，因此要把参数传给 Ren'Py，需要绕开 exe，直接用 `lib/` 下对应平台的 Python 执行根目录的启动 `.py`，再传入 `basedir`、`command` 与选项。

### 2x02 资源与脚本

#### `.rpe`

在 Early Init 阶段，Ren'Py 会遍历 `config.searchpath`（包括 `gamedir`、`common`，以及 `RENPY_SEARCHPATH` 追加的目录），对每个 `.rpe` 文件调用 `load_rpe()`：

```python
def load_rpe(fn):
    with zipfile.ZipFile(fn) as zfn:
        autorun = zfn.read("autorun.py")

    if fn in sys.path:
        sys.path.remove(fn)
    sys.path.insert(0, fn)
    exec(autorun, {'__file__': os.path.join(fn, "autorun.py")})
```

`.rpe` 是一个 zip 包，根目录有 `autorun.py`。这段代码会在加载脚本之前在游戏进程里执行。也就是说，只要把一个 `xxx.rpe` 放进 `game/`，就能在 `config.developer` 还是默认值的时候抢先执行任意 Python。

#### `.rpa`

`.rpa` 是 Ren'Py 的归档格式，分为 v1、v2、v3。Ren'Py 通过文件头判断版本；结合 `renpy/loader.py`：

- v1：使用 zlib 流作为头部；
- v2：文件头为 `RPA-2.0 <16 位十六进制偏移>`，从偏移处读取 zlib 压缩的 pickle 索引；
- v3：文件头为 `RPA-3.0 <16 位十六进制偏移> <8 位十六进制 key>`，从偏移处读取 zlib 压缩的 pickle 索引，同时索引里每个条目的 `offset` 与 `dlen` 都与 key 做了异或。

key 明文存在文件头中，因此，下面几行代码就能读出 v3 归档的索引：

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

以此为基础，社区里的 `unrpa`、`rpatool` 以及 UnRen 之类的脚本可以把归档里的文件成批取出来。


> [!HINT]
> 即使开发者修改了 Archive Handler，Ren'Py 本身的代码也并不会被加密，因此在游戏根目录的`renpy`文件夹下可以轻松地获取修改后的 Archive Handler。

#### `.rpyc` 与 `.rpy`

`load_script()` 是这样读取脚本的：

```python
self.load_appropriate_file(".rpyc", [ "_ren.py", ".rpy" ], dir, fn, initcode)
```

也就是说，`.rpyc` 的读取优先级会高于 `_ren.py` 与 `.rpy`。在发布版中，通常只带编译后的 `.rpyc`。通过社区工具（如 unrpyc，或 UnRen 脚本里集成的反编译流程），我们可以把它还原成接近原始的 `.rpy`。拿到 `.rpy` 之后，玩家可以改任意条件：

```renpy
# 原本
if trust >= 80 and cleared_chapter_3:
    jump true_ending

# 被改后
jump true_ending
```

然后直接启动游戏。这就是“一键解包”之后最常见的一类作弊：对逻辑进行修改。

### 2x03 Stage 3

开发者模式是 Ren'Py 给开发者准备的便携工具。当 `config.developer` 为真时：

- **Shift+O** 打开交互式控制台，可以执行 Ren'Py 语句和 Python，改变量、调用函数、跳转 label；
- **Shift+D** 打开开发者菜单；
- **Shift+R** 保存并重新加载脚本；
- **Shift+I** 检查鼠标下的可显示对象与样式。

对开发者来说，最危险的是控制台。玩家可以通过控制台随意地操控游戏流程。

在 Ren'Py 中，控制台本质上是一个可以随时运行的`.rpy`脚本。因此，游戏进程可以做的，控制台都能做。在控制台中，一样可以修改 `persistent`、把 `trust` 设成 100、调用 `renpy.jump("true_ending")`、执行任意 Python。

如果发布版因为测试疏忽留下了 `config.developer = True` 或 `config.console = True`，或者玩家通过解包/改脚本/放入 `.rpe` 把开关打开了，那么后面所有基于变量的防御都无从谈起。

`--warp` 可以在 `config.developer` 为真的前提下，它会让游戏尝试直接跳到 `filename:line` 处，略过其他的所有代码。

### 2x04 存档与持久化

存档文件（例如 `1-1.save`）本质上是一个 zip。以 7.6.1 的 `renpy/loadsave.py` 为例，写入时包含：

- `log`：pickle 序列化后的游戏状态；
- `json`：元数据（存档名、Ren'Py 版本、`config.version`、`_game_runtime`、创建时间等）；
- `screenshot.png`：缩略图；
- `extra_info`：额外的存档名信息；
- `renpy_version`：Ren'Py 版本；
- `signatures`：存档令牌的签名。

游戏状态使用 pickle 保存，这意味着它是 Python 的序列化数据，这带来了两类可能：

1. **改自己机器上的存档**。利用 Ren'Py 存档编辑器，可以解析 `log`，修改好感度、flag、章节数。
2. **改别人的存档再发给别人**。Ren'Py 的存档和 `persistent` 文件使用 pickle，意味着可以在 Ren'Py 加载存档过程中执行任意代码。

`persistent` 文件同样用 pickle 保存，位于存档目录下，用于跨存档保存数据。

---

## 0x03 防守
### 3x01 发布卫生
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
- 编译时留意孤立的 `.rpyc`。它们在游戏中仍然会被加载；
- 发布前解压自己的发行包，确认 `game/` 里没有测试脚本、调试命令注册、`environment.txt`。

### 3x02 资源与脚本

#### 禁止加载`.rpe`
前面提到，`.rpe`文件可以让玩家的代码在初始化阶段就被加载。从反作弊角度看，`.rpe` 的结论很直接：直接禁用。

因此，我们可以直接修改 Ren'Py 初始化逻辑，禁用`.rpe`的加载。

#### 自定义 Archive Handler

`.rpa` 对文件进行了混淆，若想要挡住 `unrpa`/`rpatool` 等工具，可以在引擎层增加或修改 Archive Handler。在 `renpy/loader.py` 里维护着一个 `archive_handlers` 列表，每个 Handler 提供：

- `get_supported_extensions()`：支持的归档扩展名；
- `get_supported_headers()`：用于识别文件头的字节串；
- `read_index(infile)`：读取索引，返回与内置格式兼容的 `{名字: [(offset, dlen[, start]), ...]}`。

`index_archives()` 会按 `config.archives` 顺序尝试 Handler 的头部，命中后调用 `read_index()`。因此，想要自定义Archive Handler，必须确保以下两件事：

1. Handler 必须在 `index_archives()` 之前注册。 `game/*.rpy` 在 Loader 初始化之后才开始加载，因此在`.rpy`中只能做到运行过程中加载 Archive；或者直接修改引擎；将注册逻辑放进启动早期会被执行的入口。例如：比如一个 `.rpe` 的 `autorun.py`。
2. 文件内容怎么读由 Loader 决定。Handler 只负责索引。读取会按`read_index()`返回的索引里的偏移、长度从归档里切字节。因此，自定义 Handler 能改变容器格式、索引编码、文件头。若要加密文件内容，需要同时对`loader`进行修改。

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
            with renpy.file(fn) as f:
                digest = hashlib.sha256(f.read()).hexdigest()
            if digest != expected:
                _ac_flag("hash:" + fn)

```

>[!HINT]
> `renpy.file()`能在普通目录和归档里按 Ren'Py 的方式打开文件。

### 3x03 运行时

上一节中，我们利用 `init 999` 关闭了控制台。接下来是在运行时确认状态。

```rpy
init 999 python:
    def _ac_on_start():
        if config.developer or config.console:
            _ac_flag("developer-or-console")

        if getattr(renpy.game.args, "warp", None):
            _ac_flag("warp")

        # 非 run 命令（lint/compile/自定义命令等）
        if getattr(renpy.game.args, "command", "run") != "run":
            _ac_flag("command")

    config.start_callbacks.append(_ac_on_start)
```

> [!HINT]
> `config.start_callbacks` 会在每次 `_start`（包括重开）时执行。`config.after_load_callbacks` 在读档后执行。`after_load` label会在回调函数执行完后运行。

### 3x04 校验

在自己的游戏状态里做一致性校验，虽然拦不住解包的玩家，但能拦住绝大多数改存档、改数值的尝试。

#### 读档后校验不变量

对关键状态做交叉检查。比如好感度 `trust`、章节 `chapter`、关键 flag：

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
> 不要因为检测到异常就让游戏崩溃或清空玩家存档，那会误伤因为版本迁移、bug 或旧存档而产生不一致的正常玩家。

#### 封签

封签（seal）是给关键数值算一个校验值，和数值存在一起，改数值而不改封签，就会被发现。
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

之后所有修改点数的地方都走 `_ac_set()`，避免游戏自身改动数值与封签对不上。

#### 蜜罐变量

蜜罐是更主动的一层。通过在全局变量中放一个看起来很重要、实际上不参与任何正确逻辑的变量（例如 `secret_unlock`），如果它意外地变成了非默认值，说明有人在盲改变量，随即 `_ac_flag("honeypot")`。

蜜罐的方式误报率极低，成本也低，但请注意不要据此自动删除玩家存档或做破坏性动作。

---

## 0x04 实战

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
