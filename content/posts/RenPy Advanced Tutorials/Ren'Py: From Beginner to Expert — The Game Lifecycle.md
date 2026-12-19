+++
date = '2026-12-18T20:56:22+08:00'
draft = false
title = "Ren'Py从入门到入土：游戏生命周期"
slug = "RenPy-Game-Lifecycle"
tags = ["Ren'Py"]
categories = ["Tutorial"]
+++
# Before Beginning
在开始前，需要提醒的是，这个系列并不真的是从**入门**开始，而是作为对于《 DDLC Mod 开发指南》之后的提升篇，涉及到对于 Ren'Py 的底层逻辑与代码改动，需要一定的 Ren'Py 开发经验与 Python 基础。对于初入者，本系列将不会对入门 Ren'Py 与 Mod 开发有任何的帮助，您应该在阅读《 DDLC Mod 开发指南》后阅读本系列。本系列旨在通过对 Ren'Py 底层代码的解读与介绍为想要提升自己的编程能力的人提供帮助。

同时需要注意的是，本栏目将以 Ren'Py 7.6.1 的源码作为基础。



## Introduction
欢迎来到 Ren'Py 从入门到入土系列的第一章：游戏生命周期。了解游戏生命周期有助于我们理解 Ren'Py 的底层运行逻辑，便于我们后面对 Ren'Py 的一系列魔改与 Mod 的制作。

在 Ren'Py 文档中，我们可以找到有关游戏生命周期的文章：[Ren’Py游戏的生命周期(lifecycle)](https://doc.renpy.cn/zh-CN/lifecycle.html)。

然而文档中对于生命周期的介绍是不全面的、缺失的。因此在本章中，我们将通过挖掘 Ren'Py 的运行流程的方式，从游戏的启动切入，去探寻 Ren'Py 真正的生命周期。利用这些流程，我们也能做一些进阶的操作（例如通过向游戏传递参数进入隐藏剧情等）。



## Stage 1：启动 Python
首先，让我们将目光聚焦到游戏根目录中生成的`*.py`文件。

这是一切的起点，当我们点击可执行文件时，首先会根据运行平台在`/lib/`查找对应的Python可执行文件，并将根目录下的`*.py`作为参数传递给Python运行。



随后，在`*.py`文件中主要干了三件事：

* 定义游戏的基础目录（`basedir`）；
* 添加 Ren'Py 的系列模块（Module）；
* 导入`renpy.bootstrap.bootstrap`并执行。


## Stage 2：初始化运行环境
### Init 1：准备 Main 的运行环境
`renpy.bootstrap.bootstrap`属于文档中启动阶段，在其中，Ren'Py 主要干了：

1. 检测游戏基础目录下是否存在`environment.txt`文件，如果存在则运行其中的代码并将运行后的命名空间中的变量同步到`os.environ`中；

2. 解析传递的参数与选项：

   其中，位置参数按照顺序有：

   * `basedir` - 定义游戏的基础目录，会覆盖之前定义的`basedir`变量

   * `command` - 运行指令，默认为`run`，接受的参数有：

     * `run` - 运行游戏，其接受选项 `--wrap`，可以直接跳转到脚本的某行

     * `lint` - 代码检查模式

     * `compile` - 编译游戏脚本

     * `rmpersistent` - 清除持久化数据

     * `quit` - 退出

     * `load-test` - 测试加载时间

   选项有：

   * `--savedir` - 指定存取目录

   * `--trace [0|1|2]` - 输出所有的 call/line 到 trace.txt 文件中

   * `--version` - 显示Ren'Py版本

   * `--compile` - 强制编译脚本

   * `--keep-orphan-rpyc` - 防止编译脚本时自动删除孤立的`*.rpyc`

   * `--safe-mode` - 强制进入安全模式，供玩家进行切换渲染器、调整帧率等操作

   值得注意的是，我们发现`renpy.exe`似乎并不会将其接受到的参数传递给 Python 可执行文件，因此若想要将参数传递给 Ren'Py 必须使用以下方式传递：（假设当前工作目录为游戏根目录）

   ```shell
   ./lib/<对应平台>/<对应Python可执行文件> <.py文件> . command=<参数>
   ```

3. 设置`gamedir`：Ren'Py 会依次遍历`game`、`data`、`launcher/game`三个目录，只要访问成功其中一个目录就将`gamedir`赋值为该目录；

4. 显示`presplash`界面；

5. 导入`renpy`模块与所有子模块；

6. 初始化`import`：将`python-packages`与`gamedir`添加至 Python 模块搜索目录中；

7. 初始化游戏相关变量，包括`config.basedir`、`config.gamedir`等；

8. 使用 try-except 进入死循环：

   * 使用 try-except 进入`renpy.main.main()`

     * 捕捉到`renpy.game.QuitException`时：如果 Exception 中 `relaunch` 最终运算值为True，将自己的可执行文件作为参数启动子进程；

     * 捕捉到`renpy.game.UtterRestartException`时：执行`renpy.reload_all`函数；

       `reload_all`函数会重置一切变量，再次初始化加载器的`import`

     * 对于其他任何异常，都会触发`sys.exit`。

   * 游戏结束后，清理所有变量，对游戏进行收尾处理；


### Init 2：准备游戏运行环境
#### Eraly Init：定义基础变量
Ren'Py在`renpy.main.main()`函数里，主要干了：

 1. 清除line cache，同步脚本，防止可能的发生的代码改变；

 2. 初始化参数处理器；

 3. 初始化界面语言解析器：对所有界面语言语法进行定义；

 4. 初始化`config`：在全局范围内定义`scene`、`show`、`hide`、`tts_function`、`notify`、`autoreload_functions`变量；

 5. 重置 live2d；

 6. 设置界面类型（pc、tablet、android等）；

#### Loader Init：初始化加载器

 7. 设置`renpy.game.basepath=gamedir`、将`basepath`添加到搜索目录中；

 8. 设置`commondir`：指向`./renpy/common/`

 9. 将环境变量中的`RENPY_SEARCHPATH`目录添加至搜索目录中；

10. 遍历`renpy.config.searchpath`，加载游戏资源：

    1. 加载 Ren'Py Extension(`*.rpe`)

       Ren'Py Extension 是一种zip文件，其中应包含一个`autorun.py`文件用于定义如何执行。

    2. 初始化文件索引：使用`renpy.loader.index_files()`对 apk、文件系统、远程文件、以及 Ren'Py Archive 中的文件构建索引。

    2. 加载 Ren'Py Archive(`*.rpa`)

       Ren'Py Archive 分为三个版本：v1、v2、v3，三个版本的加密方式不同；Ren'Py 通过`rpa`文件的文件头来判断版本决定如何解密。

       `renpy.loader`会加载 Archive 中的索引。

11. 初始化日志、`store`、`style`；

### Init 3：运行代码
#### Loading Script：加载脚本

12. 创造一个`Script`对象：

    1. 尝试读取游戏基础目录下的`lock.txt`，若存在则作为 key 值对脚本进行校验。

    2. 初始化字节码，尝试读取`cache/bytecode-<大版本号><小版本号>.rpyb`

    3. 遍历游戏目录，添加任何以`_ren.py`、`.rpy`、`.rpyc`、`.rpym`、`.rpymc`结尾的文件

13. 初始化 Ren'Py 的默认样式；

14. 加载脚本：

    1. 对所有脚本进行排序，按 Unicode 字码顺序读取；

    2. 读取脚本；

    3. 进行版本校验，若版本不一致则拒绝返回代码；

    4. 校验 key 值是否一致，不一致则拒绝返回代码；

​	在`rpy`与`rpyc`同时存在的情况下，优先读取`rpyc`中的内容。

15. 初始化存档令牌：

    存档令牌是一种用于校验存档数据的密钥，使用 ECDSA 算法。

    游戏尝试读取 gamedir 目录下的`tokens`文件夹，加载签名密钥和校验密钥；若没有则不启用存档令牌。

16. 初始化偏好设置；

17. 初始化存档位置：

    首先是用户文件夹，再寻找 gamedir 下`saves`文件夹中的存档，最后遍历`renpy.config.extra_savedirs`查找额外的存档目录。

18. 更新所有存档，使用签名密钥签名；

19. 初始化持久化数据；

20. 开始执行`init`块下代码；

21. 查找重复label并报告；

22. 按照名称排序图片；

23. 分析可能需要被进一步解析的代码行，编译ATL语言；

24. 重载存档元数据；再次查找 Ren'Py Archive 文件，防止可能的 rpa 文件更变；

25. 设置`renpy.game.less_memory`、`renpy.game.less_mouse`、`renpy.game.less_updates`为 os.environ 中的值；

26. 初始化图像缓存；

27. 复制一份干净的命名空间；

28. 配置 gc；

## Stage 3：正式进入游戏
29. 进入循环：

    1. 如果`restart`运算值为真，则执行`before_restart`，将所有界面`restarting`赋值为真；

    2. 使用 try-except 运行`run`函数：

       * 重置所有命名空间；

       * 初始化翻译；

       * 重新构建编译样式缓存；

       * 分析界面；

       * 准备显示界面；

       * 若`restart`运算值不为真，则保存`pyanalysis`与字节码；

       * 结束 presplash 界面显示；

       * 重新初始化日志；

       * 切换上下文；

       * 跳转到`_start`或`start`标签：

         `_start`标签被定义在`renpy/common/00start.rpy`文件中，其中：

         1. 执行所有的 default 语句，预加载主界面；

         2. 从 os.environ 中获取`RENPY_AUTO_LOAD`，并在设置了的情况下自动读档；

         3. 备份旧`_game_menu_screen`、`_history`变量，重置变量；

         4. 若 os.environ 中`RENPY_SKIP_SPLASHSCREEN`运算值不为 True，并且可以加载 splashscreen 标签，则调用；

         5. 恢复旧`_game_menu_screen`、`_history`变量；

         6. 播放主界面音乐（如果有）；

         7. 停止预加载主界面；

         8. 跳转到`_restart`变量的第二个元素；


       * 执行代码，直到一个 Exception 被引起（RestartContext 与 RestartTopContext 除外）；

         `restart`被赋值为一个三元元组，其中第一个是结束游戏的转场，第二个元素是`"_invoke_main_menu"`，第三个元素是`"_main_menu"`。

         `_invoke_main_menu`、`_main_menu` 被定义在`renpy/common/00start.rpy`中。

         其中`_invoke_main_menu`会先判断`_restart`变量运算值是否为 True，若是则在新的上下文中跳转到`_restart`的第三个元素，否则读取`RENPY_SKIP_MAIN_MENU`变量，若为 False 则跳转到`_main_menu`；若`_main_menu`返回，则跳转到`start`标签；

         `_main_menu`则会跳转到`_main_menu_screen`，先执行`before_main_menu`，再依次跳转到`main_menu`、`main_menu_screen`、`_library_main_menu`标签；

       * 若捕捉到 QuitException，则淡出音频，执行 finally 中的代码，再次`raise`跳出死循环；

       * 若捕捉到 FullRestartException，则将`restart`赋值为 Exception 的`reason`变量。

       运行结束后，进入 finally 代码：更新持久化数据，重置 live2d，保存游戏，执行退出的回调函数，结束`main`函数运行。



通过对 Ren'Py 的生命周期与部分运行细节的了解，我们在进行一些对 Ren'Py 的修改时便知道从哪里入手了。

例如：我们正在制作一款剧情解密向的 Mod，想要通过修改环境变量的方式解锁真结局，便可以通过 environment.txt 文件修改，也可以通过修改读取的目录与文件提升谜题难度；亦或是想要避免玩家解包代码获取一些版权资源或是查看源代码作弊的行为，也可以通过修改、增加`renpy.loader`中的 Archive Handler 达到废除“一键解包”的傻瓜式操作。
