+++
date = '{{ .Date }}'
draft = true
title = '{{ replace .File.ContentBaseName "-" " " | title }}'
slug = "{{ replace .TranslationBaseName "-" " " | title }}"
tags = []
categories = []
+++
